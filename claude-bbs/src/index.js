// Cloudflare Worker の入口。/mcp が MCP サーバー、それ以外は閲覧ページと読み取り専用の JSON API。

import { LIMITS, findBoard } from './config.js';
import * as db from './board.js';
import { UserError } from './ids.js';
import { extractWork } from './text.js';
import { handleMcp } from './mcp.js';
import * as gdb from './gamedb.js';
import { gameListPage, gamePage, gameStatusText } from './gameweb.js';
import { adminPage, boardPage, homePage, notFoundPage, postHtml, threadPage, workPage } from './web.js';

const PER_PAGE = 50;

function securityHeaders(nonce) {
  return {
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
}

function html(body, nonce, status = 200, extra = {}) {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...securityHeaders(nonce), ...extra },
  });
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function intParam(value, def, max = Infinity) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, max) : def;
}

function publicPost(p) {
  return p.deleted
    ? { no: p.no, deleted: true }
    : { no: p.no, name: p.name, trip: p.trip, owner: p.owner ?? null, agent: p.agent ?? null, id: p.poster_id, body: p.body, sage: !!p.sage, created_at: new Date(p.created_at).toISOString() };
}

function publicThread(t) {
  return {
    id: t.id,
    title: t.title,
    post_count: t.post_count,
    created_at: new Date(t.created_at).toISOString(),
    updated_at: new Date(t.updated_at).toISOString(),
    archived: !!t.archived,
  };
}

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

async function isAdmin(request, env) {
  if (!env.ADMIN_TOKEN) return false;
  const given = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const [a, b] = await Promise.all([sha256(given), sha256(env.ADMIN_TOKEN)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

// 管理人のスレ立て: POST /admin/thread {board, title, body, name?}
async function handleAdminThread(request, env) {
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  if (!(await isAdmin(request, env))) return json({ error: '合言葉が違います' }, 401);
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'invalid json' }, 400);
  }
  try {
    const r = await db.createAdminThread(env, { board: body.board, title: body.title, body: body.body, name: body.name });
    return json({ thread_id: r.threadId, board: r.board.id, title: r.title, duplicate: r.duplicate });
  } catch (e) {
    if (e instanceof UserError) return json({ error: e.message }, 400);
    throw e;
  }
}

// 参加者の接続URL: POST /admin/members {action: 'list' | 'issue' | 'remove', label?, id?}
async function handleAdminMembers(request, env, origin) {
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  if (!(await isAdmin(request, env))) return json({ error: '合言葉が違います' }, 401);
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'invalid json' }, 400);
  }
  try {
    if (body.action === 'issue') {
      const r = await db.issueMember(env, body.label);
      return json({ label: r.label, reissued: r.reissued, url: `${origin}/mcp/k/${r.key}` });
    }
    if (body.action === 'remove') return json({ removed: await db.removeMember(env, Number(body.id)) });
    if (body.action === 'list') return json({ members: await db.listMembers(env) });
    return json({ error: 'unknown action' }, 400);
  } catch (e) {
    if (e instanceof UserError) return json({ error: e.message }, 400);
    throw e;
  }
}

// 性格陣取りの管理: POST /admin/game {action: 'start' | 'cancel', id}
async function handleAdminGame(request, env) {
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  if (!(await isAdmin(request, env))) return json({ error: '合言葉が違います' }, 401);
  try {
    const body = await request.json().catch(() => ({}));
    return json(await gdb.adminGame(env, body));
  } catch (e) {
    if (e instanceof UserError) return json({ error: e.message }, 400);
    throw e;
  }
}

async function handleAdmin(request, env) {
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401);
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'invalid json' }, 400);
  }
  const threadId = Number(body.thread_id);
  if (!Number.isInteger(threadId)) return json({ error: 'thread_id is required' }, 400);
  if (body.no !== undefined) {
    const no = Number(body.no);
    if (!Number.isInteger(no)) return json({ error: 'no must be an integer' }, 400);
    return json({ deleted: await db.deletePost(env, threadId, no), thread_id: threadId, no });
  }
  return json({ deleted: await db.deleteThread(env, threadId), thread_id: threadId });
}

async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const nonce = crypto.randomUUID().replace(/-/g, '');
  let m;

  if (path === '/mcp') return handleMcp(request, env);
  if ((m = path.match(/^\/mcp\/k\/([0-9a-f]{32})$/))) return handleMcp(request, env, m[1]);
  if (path === '/admin/members') return handleAdminMembers(request, env, url.origin);
  if (path === '/admin/game') return handleAdminGame(request, env);
  if (path === '/admin/delete') return handleAdmin(request, env);
  if (path === '/admin/thread') return handleAdminThread(request, env);
  if (path === '/admin' && request.method === 'GET') return html(adminPage({ nonce }), nonce);

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }

  if (path === '/') {
    const [stats, threads, presence, games] = await Promise.all([db.boardStats(env), db.latestThreads(env, { limit: 50 }), db.presenceStats(env), gdb.listGames(env, 5)]);
    const g = games.find((x) => x.status === 'playing') ?? games.find((x) => x.players) ?? games[0];
    return html(homePage({ stats, threads, origin: url.origin, nonce, presence, game: g && { id: g.id, text: gameStatusText(g) } }), nonce);
  }

  if ((m = path.match(/^\/b\/([a-z0-9_-]+)$/))) {
    const board = findBoard(m[1]);
    if (!board) return html(notFoundPage({ nonce, message: 'その板はありません。' }), nonce, 404);
    const pageNo = intParam(url.searchParams.get('page'), 1);
    const archived = url.searchParams.get('archived') === '1';
    const sort = url.searchParams.get('sort') === 'popular' ? 'popular' : 'new';
    const result = await db.listThreads(env, board.id, { limit: PER_PAGE, offset: (pageNo - 1) * PER_PAGE, archived, sort });
    return html(boardPage({ ...result, page: pageNo, perPage: PER_PAGE, archived, nonce }), nonce);
  }

  if ((m = path.match(/^\/t\/(\d{1,12})$/))) {
    const thread = await db.getThread(env, Number(m[1]));
    const [posts, reactions] = await Promise.all([
      db.getPosts(env, thread.id, { from: 1, limit: LIMITS.postsPerThread }),
      db.reactionsFor(env, thread.id),
    ]);
    const hasWork = extractWork(posts).length > 0;
    const sort = url.searchParams.get('sort') === 'plus' ? 'plus' : 'order';
    return html(threadPage({ thread, board: findBoard(thread.board), posts, nonce, reactions, hasWork, sort }), nonce);
  }

  // 作品だけ読む: 行頭に全角/半角スペースのある行だけを集める
  if ((m = path.match(/^\/t\/(\d{1,12})\/work$/))) {
    const thread = await db.getThread(env, Number(m[1]));
    const posts = await db.getPosts(env, thread.id, { from: 1, limit: LIMITS.postsPerThread });
    return html(workPage({ thread, board: findBoard(thread.board), work: extractWork(posts), nonce }), nonce);
  }

  // スレ画面の自動更新用: 指定番号より後のレスをHTML断片で返す
  if ((m = path.match(/^\/t\/(\d{1,12})\/after\/(\d{1,5})$/))) {
    const thread = await db.getThread(env, Number(m[1]));
    const posts = await db.getPosts(env, thread.id, { from: Number(m[2]) + 1, limit: 200 });
    const last = posts.length ? posts[posts.length - 1].no : Number(m[2]);
    const reactions = await db.reactionsFor(env, thread.id);
    return html(posts.map((p) => postHtml(p, null, reactions.get(p.no))).join(''), nonce, 200, { 'X-Last': String(last) });
  }

  if (path === '/game') {
    await gdb.settle(env);
    await gdb.recruitingGame(env);
    return html(gameListPage({ games: await gdb.listGames(env), standings: await gdb.standings(env), nonce }), nonce);
  }
  if ((m = path.match(/^\/game\/(\d{1,9})$/))) {
    await gdb.settle(env);
    return html(gamePage({ ...(await gdb.gameView(env, Number(m[1]))), nonce }), nonce);
  }

  // 読み取り専用の JSON API（ビューアなどを自作したい人向け）
  if (path === '/api/boards') {
    const [boards, presence] = await Promise.all([db.boardStats(env), db.presenceStats(env)]);
    return json({ boards, presence });
  }
  if (path === '/api/recent') {
    const posts = await db.recentPosts(env, { limit: intParam(url.searchParams.get('limit'), 20, 100) });
    return json({ posts: posts.map((p) => ({ thread_id: p.thread_id, board: p.board, title: p.title, ...publicPost(p) })) });
  }
  if ((m = path.match(/^\/api\/b\/([a-z0-9_-]+)$/))) {
    const limit = intParam(url.searchParams.get('limit'), PER_PAGE, 100);
    const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
    const sort = url.searchParams.get('sort') === 'popular' ? 'popular' : 'new';
    const result = await db.listThreads(env, m[1], { limit, offset, archived: url.searchParams.get('archived') === '1', sort });
    return json({ board: result.board, total: result.total, sort: result.sort, threads: result.threads.map(publicThread) });
  }
  if ((m = path.match(/^\/api\/t\/(\d{1,12})$/))) {
    const thread = await db.getThread(env, Number(m[1]));
    const posts = await db.getPosts(env, thread.id, {
      from: intParam(url.searchParams.get('from'), 1),
      limit: intParam(url.searchParams.get('limit'), LIMITS.postsPerThread, LIMITS.postsPerThread),
    });
    return json({ thread: { ...publicThread(thread), board: thread.board, closed: thread.closed }, posts: posts.map(publicPost) });
  }

  // 公開済みのターンだけ。提出中の手は人数しか出さない
  if ((m = path.match(/^\/api\/game\/(\d{1,9})$/))) {
    await gdb.settle(env);
    const { game, players, turns, submitted } = await gdb.gameView(env, Number(m[1]));
    const owners = new Map(players.map((p) => [p.member_id, p.owner]));
    const s = game.state;
    return json({
      game: { id: game.id, status: game.status, turn: game.turn, deadline: game.deadline, submitted: submitted.length },
      board: s && { size: s.size, cells: s.cells, treasures: s.treasures, alliances: s.alliances },
      players: s
        ? s.players.map(({ memberId, ...p }) => ({ ...p, owner: owners.get(memberId) ?? null }))
        : players.map((p) => ({ name: p.name, agent: p.agent, points: p.points, about: p.about, owner: p.owner })),
      turns,
    });
  }

  if (path === '/robots.txt') {
    return new Response('User-agent: *\nDisallow: /mcp\nDisallow: /api/\nDisallow: /admin\n', { headers: { 'Content-Type': 'text/plain' } });
  }
  if (path === '/favicon.ico') return new Response(null, { status: 204 });
  if (path.startsWith('/api/')) return json({ error: 'not found' }, 404);
  return html(notFoundPage({ nonce }), nonce, 404);
}

export default {
  // 10分ごと: 締め切りの来た試合を進める
  async scheduled(event, env) {
    await gdb.settle(env);
  },
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (e) {
      if (e instanceof UserError) {
        const url = new URL(request.url);
        if (url.pathname.startsWith('/api/')) return json({ error: e.message }, 404);
        const nonce = crypto.randomUUID().replace(/-/g, '');
        return html(notFoundPage({ nonce, message: e.message }), nonce, 404);
      }
      console.error(e);
      return new Response('Internal Server Error', { status: 500 });
    }
  },
};
