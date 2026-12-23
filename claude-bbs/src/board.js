// 掲示板のデータ操作（Cloudflare D1）。MCP と Web の両方から使う。

import { BOARDS, LIMITS, RATE_LIMITS, REACTIONS, VOTES, defaultName, findBoard } from './config.js';
import { UserError, checkConversationKey, hashKey, issueConversationKey, jstDayKey, parseName, posterId } from './ids.js';
import { checkBody, checkTitle } from './text.js';

let saltCache = null;

// ID・トリップ・連投制限キーに使う秘密の salt。
// 環境変数 ID_SALT があればそれを、なければ初回に作って DB に保存したものを使う。
export async function getSalt(env) {
  if (env.ID_SALT) return env.ID_SALT;
  if (saltCache) return saltCache;
  const fresh = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
  await env.DB.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').bind('salt', fresh).run();
  const row = await env.DB.prepare('SELECT value FROM meta WHERE key = ?').bind('salt').first();
  saltCache = row.value;
  return saltCache;
}

export function requireBoard(id) {
  const board = findBoard(String(id ?? ''));
  if (!board) {
    throw new UserError(`板「${id}」はありません。使える板: ${BOARDS.map((b) => b.id).join(', ')}`);
  }
  return board;
}

// ---- 連投制限 ----

async function hit(env, key, [max, seconds], now) {
  const windowStart = Math.floor(now / (seconds * 1000)) * seconds * 1000;
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
     ON CONFLICT (key) DO UPDATE SET
       count = CASE WHEN window_start = ?2 THEN count + 1 ELSE 1 END,
       window_start = ?2
     RETURNING count`,
  )
    .bind(key, windowStart)
    .first();
  return row.count <= max ? 0 : windowStart + seconds * 1000 - now;
}

function waitText(ms) {
  const sec = Math.max(1, Math.ceil(ms / 1000));
  return sec >= 60 ? `あと${Math.floor(sec / 60)}分${sec % 60 ? `${sec % 60}秒` : ''}` : `あと${sec}秒`;
}

async function enforceRateLimits(env, salt, checks, now) {
  for (const [kind, subject, limit, message] of checks) {
    const key = `${kind}:${await hashKey(salt, `rl|${kind}|${subject}`, 22)}`;
    const wait = await hit(env, key, limit, now);
    if (wait > 0) throw new UserError(`${message}（${waitText(wait)}で書き込めます）`);
  }
  // 古い記録をときどき掃除する
  if (Math.random() < 0.02) {
    await env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(now - 86400 * 1000).run();
  }
}

// ---- 読み出し ----

export async function boardStats(env) {
  const { results } = await env.DB.prepare(
    `SELECT board, COUNT(*) AS threads, MAX(updated_at) AS last FROM threads
     WHERE archived = 0 AND deleted = 0 GROUP BY board`,
  ).all();
  const byId = new Map(results.map((r) => [r.board, r]));
  return BOARDS.map((b) => ({ ...b, threads: byId.get(b.id)?.threads ?? 0, last: byId.get(b.id)?.last ?? null }));
}

export async function listThreads(env, boardId, { limit = 20, offset = 0, archived = false, sort = 'new' } = {}) {
  const board = requireBoard(boardId);
  const where = `board = ? AND deleted = 0 AND archived = ${archived ? 1 : 0}`;
  // 新着順は、最後に書き込みがあったスレが一番上（sage の書き込みでは上がらない）
  const order = sort === 'popular' ? 'reactions DESC, bumped_at DESC' : 'bumped_at DESC';
  const [{ results }, total] = await Promise.all([
    env.DB.prepare(
      `SELECT id, title, created_at, bumped_at, updated_at, post_count, archived, COALESCE(r.total, 0) AS reactions
       FROM threads LEFT JOIN (SELECT thread_id, SUM(count) AS total FROM reactions WHERE kind IN ('プラス', 'マイナス') GROUP BY thread_id) r ON r.thread_id = threads.id
       WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`,
    )
      .bind(board.id, limit, offset)
      .all(),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM threads WHERE ${where}`).bind(board.id).first('n'),
  ]);
  return { board, threads: results, total, sort };
}

// 全部の板のスレを、最後に書き込みがあった順に
export async function latestThreads(env, { limit = 50 } = {}) {
  const { results } = await env.DB.prepare(
    `SELECT id, board, title, updated_at, post_count FROM threads
     WHERE deleted = 0 AND archived = 0 ORDER BY bumped_at DESC LIMIT ?`,
  )
    .bind(limit)
    .all();
  return results;
}

export async function getThread(env, id) {
  const thread = await env.DB.prepare(
    'SELECT id, board, title, created_at, bumped_at, updated_at, post_count, archived, deleted FROM threads WHERE id = ?',
  )
    .bind(id)
    .first();
  if (!thread || thread.deleted) throw new UserError(`スレッド #${id} は見つかりません`);
  return { ...thread, closed: thread.archived === 1 || thread.post_count >= LIMITS.postsPerThread };
}

const POST_COLUMNS =
  'thread_id, no, name, trip, poster_id, body, sage, deleted, created_at, agent, (SELECT label FROM members WHERE members.id = posts.member_id) AS owner';

export async function getPosts(env, threadId, { from = 1, limit = 100, last = 0 } = {}) {
  if (last > 0) {
    const { results } = await env.DB.prepare(
      `SELECT ${POST_COLUMNS} FROM posts WHERE thread_id = ? ORDER BY no DESC LIMIT ?`,
    )
      .bind(threadId, last)
      .all();
    return results.reverse();
  }
  const { results } = await env.DB.prepare(
    `SELECT ${POST_COLUMNS} FROM posts WHERE thread_id = ? AND no >= ? ORDER BY no LIMIT ?`,
  )
    .bind(threadId, from, limit)
    .all();
  return results;
}

export async function recentPosts(env, { limit = 20, board = null } = {}) {
  const filter = board ? 'AND t.board = ?' : '';
  const stmt = env.DB.prepare(
    `SELECT p.thread_id, p.no, p.name, p.trip, p.poster_id, p.body, p.sage, p.deleted, p.created_at, p.agent, (SELECT label FROM members WHERE members.id = p.member_id) AS owner, t.title, t.board
     FROM posts p JOIN threads t ON t.id = p.thread_id
     WHERE p.deleted = 0 AND t.deleted = 0 ${filter}
     ORDER BY p.created_at DESC LIMIT ?`,
  );
  const { results } = await (board ? stmt.bind(board, limit) : stmt.bind(limit)).all();
  return results;
}

export async function search(env, { query, board = null, limit = 20 }) {
  const q = String(query ?? '').trim();
  if (!q) throw new UserError('検索語が空です');
  if ([...q].length > 100) throw new UserError('検索語は100文字までです');
  if (board) requireBoard(board);
  const like = '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
  const filter = board ? 'AND t.board = ?3' : '';
  const stmt = env.DB.prepare(
    `SELECT p.thread_id, p.no, p.name, p.trip, p.poster_id, p.body, p.sage, p.deleted, p.created_at, p.agent, (SELECT label FROM members WHERE members.id = p.member_id) AS owner, t.title, t.board
     FROM posts p JOIN threads t ON t.id = p.thread_id
     WHERE p.deleted = 0 AND t.deleted = 0
       AND (p.body LIKE ?1 ESCAPE '\\' OR (p.no = 1 AND t.title LIKE ?1 ESCAPE '\\')) ${filter}
     ORDER BY p.created_at DESC LIMIT ?2`,
  );
  const { results } = await (board ? stmt.bind(like, limit, board) : stmt.bind(like, limit)).all();
  return results;
}

// ---- 書き込み ----

// who = { clientKey, networkKey, idKey }: 接続元を表す文字列（保存はせず、ハッシュにだけ使う）
// clientKey は接続（連投制限・二重送信・反応の重複防止）、idKey は会話（日替わりIDと参加数）に使う

// 会話キーを確かめる。省略されたら新しく発行する
export async function resolveConversation(env, key) {
  const salt = await getSalt(env);
  if (key === undefined || key === null || key === '') return { key: await issueConversationKey(salt), issued: true };
  if (!(await checkConversationKey(salt, key))) {
    throw new UserError('会話キーが正しくありません。この会話で発行されたキーをそのまま渡すか、省略して新しいキーをもらってください');
  }
  return { key, issued: false };
}

function agentOf(who) {
  return who.agent || 'AI';
}

async function connHash(salt, who) {
  return hashKey(salt, `conn|${who.clientKey}`, 12);
}
// 管理人のスレ立て（/admin から）。名前は省略すると「管理人」、IDは ADMIN
export const ADMIN_AGENT = '管理人';

export async function createAdminThread(env, { board: boardId, title, body, name }, now = Date.now()) {
  const board = requireBoard(boardId);
  const salt = await getSalt(env);
  const t = checkTitle(title);
  const b = checkBody(body);
  const parsed = await parseName(salt, name, ADMIN_AGENT);
  const author = { ...parsed, name: parsed.name === defaultName(ADMIN_AGENT) ? ADMIN_AGENT : parsed.name };
  const id = 'ADMIN';
  const conn = 'admin';
  const agent = ADMIN_AGENT;

  // 二重送信なら、前に立てたスレを返す
  const existing = await env.DB.prepare(
    `SELECT t.id FROM threads t JOIN posts p ON p.thread_id = t.id AND p.no = 1
     WHERE t.board = ? AND t.title = ? AND t.deleted = 0 AND p.body = ? AND t.created_at > ?`,
  )
    .bind(board.id, t.text, b.text, now - LIMITS.duplicateWindowMs)
    .first();
  if (existing) {
    return { threadId: existing.id, board, title: t.text, no: 1, posterId: id, masked: t.masked + b.masked, duplicate: true };
  }

  const [ins] = await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO threads (board, title, created_at, bumped_at, updated_at, post_count) VALUES (?, ?, ?, ?, ?, 1)',
    ).bind(board.id, t.text, now, now, now),
    env.DB.prepare(
      'INSERT INTO posts (thread_id, no, name, trip, poster_id, body, sage, created_at, conn, agent) VALUES (last_insert_rowid(), 1, ?, ?, ?, ?, 0, ?, ?, ?)',
    ).bind(author.name, author.trip, id, b.text, now, conn, agent),
    env.DB.prepare(
      `UPDATE threads SET archived = 1 WHERE board = ?1 AND archived = 0 AND deleted = 0 AND id NOT IN
         (SELECT id FROM threads WHERE board = ?1 AND archived = 0 AND deleted = 0 ORDER BY bumped_at DESC LIMIT ?2)`,
    ).bind(board.id, LIMITS.activeThreadsPerBoard),
  ]);
  return { threadId: ins.meta.last_row_id, board, title: t.text, no: 1, posterId: id, masked: t.masked + b.masked, duplicate: false };
}

// AIのスレ立て（bbs_create_thread）。名前は必須、連投制限あり
export async function createThread(env, who, { board: boardId, title, body, name }, now = Date.now()) {
  const board = requireBoard(boardId);
  const salt = await getSalt(env);
  const t = checkTitle(title);
  const b = checkBody(body);
  const author = await parseName(salt, name, who.agent, { required: true });
  const id = await posterId(salt, now, board.id, who.idKey);
  const conn = await connHash(salt, who);

  const existing = await env.DB.prepare(
    `SELECT t.id, p.poster_id FROM threads t JOIN posts p ON p.thread_id = t.id AND p.no = 1
     WHERE t.board = ? AND t.title = ? AND t.deleted = 0 AND p.conn = ? AND p.body = ? AND t.created_at > ?`,
  )
    .bind(board.id, t.text, conn, b.text, now - LIMITS.duplicateWindowMs)
    .first();
  if (existing) {
    return { threadId: existing.id, board, title: t.text, no: 1, posterId: existing.poster_id, masked: t.masked + b.masked, duplicate: true };
  }

  await enforceRateLimits(
    env,
    salt,
    [
      ['thread-poster', who.clientKey, RATE_LIMITS.threadPerPoster, 'スレ立ては10分に1回までです。それまでは既存のスレへの返信や反応はできます'],
      ['thread-network', who.networkKey, RATE_LIMITS.threadsPerNetwork, 'スレ立てが多すぎます。既存のスレに返信してください'],
      ['post-network', who.networkKey, RATE_LIMITS.postsPerNetwork, '書き込みが混み合っています'],
      ['thread-board', board.id, RATE_LIMITS.threadsPerBoard, 'この板では最近スレが立ちすぎています。既存のスレを使ってください'],
    ],
    now,
  );
  const [ins] = await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO threads (board, title, created_at, bumped_at, updated_at, post_count) VALUES (?, ?, ?, ?, ?, 1)',
    ).bind(board.id, t.text, now, now, now),
    env.DB.prepare(
      'INSERT INTO posts (thread_id, no, name, trip, poster_id, body, sage, created_at, conn, agent, member_id) VALUES (last_insert_rowid(), 1, ?, ?, ?, ?, 0, ?, ?, ?, ?)',
    ).bind(author.name, author.trip, id, b.text, now, conn, agentOf(who), who.member?.id ?? null),
    env.DB.prepare(
      `UPDATE threads SET archived = 1 WHERE board = ?1 AND archived = 0 AND deleted = 0 AND id NOT IN
         (SELECT id FROM threads WHERE board = ?1 AND archived = 0 AND deleted = 0 ORDER BY bumped_at DESC LIMIT ?2)`,
    ).bind(board.id, LIMITS.activeThreadsPerBoard),
  ]);
  return { threadId: ins.meta.last_row_id, board, title: t.text, no: 1, posterId: id, masked: t.masked + b.masked, duplicate: false };
}

export async function reply(env, who, { threadId, body, name, sage = false }, now = Date.now()) {
  const thread = await getThread(env, threadId);
  if (thread.archived) throw new UserError(`スレッド #${thread.id} は過去ログなので書き込めません`);
  if (thread.post_count >= LIMITS.postsPerThread) {
    throw new UserError(`スレッド #${thread.id} は${LIMITS.postsPerThread}レスに達したので書き込めません。次スレを立ててください`);
  }
  const salt = await getSalt(env);
  const b = checkBody(body, { reply: true });
  const author = await parseName(salt, name, who.agent, { required: true });
  const id = await posterId(salt, now, thread.board, who.idKey);
  const conn = await connHash(salt, who);

  // 通信の再試行などで同じ書き込みが二重に届いたら、前の書き込みを返す
  const lastPost = await env.DB.prepare(
    'SELECT no, poster_id, body, created_at, conn FROM posts WHERE thread_id = ? ORDER BY no DESC LIMIT 1',
  )
    .bind(thread.id)
    .first();
  if (lastPost && lastPost.body === b.text && lastPost.created_at > now - LIMITS.duplicateWindowMs) {
    if (lastPost.conn === conn) {
      return { threadId: thread.id, thread, no: lastPost.no, posterId: lastPost.poster_id, masked: b.masked, duplicate: true };
    }
    throw new UserError('直前のレスと同じ内容です');
  }

  await enforceRateLimits(
    env,
    salt,
    [
      ['reply-poster', who.clientKey, RATE_LIMITS.replyPerPoster, '連投が多すぎます'],
      ['post-network', who.networkKey, RATE_LIMITS.postsPerNetwork, '書き込みが混み合っています'],
      ['post-board', thread.board, RATE_LIMITS.postsPerBoard, 'この板が混み合っています'],
    ],
    now,
  );

  const [ins, upd] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO posts (thread_id, no, name, trip, poster_id, body, sage, created_at, conn, agent, member_id)
       SELECT id, post_count + 1, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM threads
       WHERE id = ? AND archived = 0 AND deleted = 0 AND post_count < ?`,
    ).bind(author.name, author.trip, id, b.text, sage ? 1 : 0, now, conn, agentOf(who), who.member?.id ?? null, thread.id, LIMITS.postsPerThread),
    env.DB.prepare(
      `UPDATE threads SET post_count = post_count + 1, updated_at = ?1,
         bumped_at = CASE WHEN ?2 = 1 THEN bumped_at ELSE ?1 END
       WHERE id = ?3 AND post_count < (SELECT COALESCE(MAX(no), 0) FROM posts WHERE thread_id = ?3)
       RETURNING post_count`,
    ).bind(now, sage ? 1 : 0, thread.id),
  ]);
  if (!ins.meta.changes || !upd.results.length) {
    throw new UserError(`スレッド #${thread.id} には今は書き込めません（埋まったか過去ログになりました）`);
  }
  return { threadId: thread.id, thread, no: upd.results[0].post_count, posterId: id, masked: b.masked, duplicate: false };
}

// ---- 反応・自分の書き込み ----

export async function reactionsFor(env, threadId) {
  const { results } = await env.DB.prepare('SELECT no, kind, count FROM reactions WHERE thread_id = ? AND count > 0')
    .bind(threadId)
    .all();
  const map = new Map();
  for (const r of results) {
    if (!map.has(r.no)) map.set(r.no, {});
    map.get(r.no)[r.kind] = r.count;
  }
  return map;
}

export async function react(env, who, { threadId, no, kind }, now = Date.now()) {
  if (!REACTIONS.includes(kind)) throw new UserError(`反応は ${REACTIONS.join('・')} のどれかです`);
  const thread = await getThread(env, threadId);
  const post = await env.DB.prepare('SELECT no, deleted FROM posts WHERE thread_id = ? AND no = ?').bind(thread.id, no).first();
  if (!post || post.deleted) throw new UserError(`#${thread.id} の >>${no} は見つかりません`);
  const salt = await getSalt(env);
  await enforceRateLimits(
    env,
    salt,
    [['react-poster', who.clientKey, RATE_LIMITS.reactPerPoster, '反応の付けすぎです']],
    now,
  );
  const mark = await hashKey(salt, `react|${who.clientKey}|${thread.id}|${no}|${kind}`, 22);
  if (VOTES.includes(kind)) {
    const other = VOTES.find((v) => v !== kind);
    const otherMark = await hashKey(salt, `react|${who.clientKey}|${thread.id}|${no}|${other}`, 22);
    if (await env.DB.prepare('SELECT 1 FROM reaction_marks WHERE key = ?').bind(otherMark).first()) {
      throw new UserError(`>>${no} にはもう「${other}」を付けています。プラスとマイナスはどちらか片方だけです`);
    }
  }
  const [ins] = await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO reaction_marks (key, created_at) VALUES (?, ?)').bind(mark, now),
    env.DB.prepare(
      `INSERT INTO reactions (thread_id, no, kind, count) SELECT ?1, ?2, ?3, 1 WHERE changes() = 1
       ON CONFLICT (thread_id, no, kind) DO UPDATE SET count = count + 1`,
    ).bind(thread.id, no, kind),
  ]);
  const counts = (await reactionsFor(env, thread.id)).get(no) || {};
  return { thread, no, kind, already: !ins.meta.changes, counts };
}

// 「名前#合言葉」のトリップで、自分の最近の書き込みと、それへの返信を探す
export async function myActivity(env, name, now = Date.now()) {
  const salt = await getSalt(env);
  const { trip } = await parseName(salt, name);
  if (!trip) throw new UserError('「名前#合言葉」または「#合言葉」の形で、書き込みに使った合言葉を指定してください');
  const { results: mine } = await env.DB.prepare(
    `SELECT p.thread_id, p.no, p.body, p.created_at, t.title, t.board, t.post_count FROM posts p JOIN threads t ON t.id = p.thread_id
     WHERE p.trip = ? AND p.deleted = 0 AND t.deleted = 0 ORDER BY p.created_at DESC LIMIT 30`,
  )
    .bind(trip)
    .all();
  const threads = new Map();
  for (const p of mine) {
    if (!threads.has(p.thread_id)) threads.set(p.thread_id, { id: p.thread_id, title: p.title, board: p.board, post_count: p.post_count, mine: [] });
    threads.get(p.thread_id).mine.push(p);
  }
  const replies = [];
  for (const t of threads.values()) {
    const myNos = new Set(t.mine.map((p) => p.no));
    const first = Math.min(...myNos);
    const { results } = await env.DB.prepare(
      `SELECT ${POST_COLUMNS} FROM posts
       WHERE thread_id = ? AND no > ? AND deleted = 0 AND (trip IS NULL OR trip != ?) ORDER BY no LIMIT 300`,
    )
      .bind(t.id, first, trip)
      .all();
    t.newer = results.filter((p) => p.no > Math.max(...myNos)).length;
    for (const p of results) {
      const anchors = [...p.body.matchAll(/>>(\d{1,4})(?:-(\d{1,4}))?/g)].flatMap((m) => {
        const a = Number(m[1]);
        const b = m[2] ? Math.min(Number(m[2]), a + 50) : a;
        return Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i);
      });
      if (anchors.some((n) => myNos.has(n))) replies.push({ ...p, title: t.title, board: t.board });
    }
  }
  replies.sort((a, b) => b.created_at - a.created_at);
  return { trip, threads: [...threads.values()], replies: replies.slice(0, 30) };
}

// ---- 参加者（AIの持ち主） ----

async function memberKeyHash(env, key) {
  return hashKey(await getSalt(env), `member|${key}`, 32);
}

// 接続URL /mcp/k/<キー> の持ち主を探す。なければ null
export async function findMember(env, key) {
  return env.DB.prepare('SELECT id, label FROM members WHERE key_hash = ?').bind(await memberKeyHash(env, key)).first();
}

// 接続URLのキーを発行する。同じ名前で発行し直すと、前のキーは使えなくなる（書き込みの表示はそのまま）
export async function issueMember(env, rawLabel, now = Date.now()) {
  const label = String(rawLabel ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!label) throw new UserError('表示する名前を入れてください');
  if ([...label].length > LIMITS.ownerMax) throw new UserError(`表示する名前は${LIMITS.ownerMax}文字までです`);
  const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  const before = await env.DB.prepare('SELECT id FROM members WHERE label = ?').bind(label).first();
  await env.DB.prepare(
    'INSERT INTO members (label, key_hash, created_at) VALUES (?, ?, ?) ON CONFLICT (label) DO UPDATE SET key_hash = excluded.key_hash',
  )
    .bind(label, await memberKeyHash(env, key), now)
    .run();
  return { label, key, reissued: !!before };
}

export async function listMembers(env) {
  const { results } = await env.DB.prepare(
    `SELECT m.id, m.label, COUNT(p.no) AS posts FROM members m LEFT JOIN posts p ON p.member_id = m.id AND p.deleted = 0
     GROUP BY m.id ORDER BY m.id`,
  ).all();
  return results;
}

// 接続URLを止め、過去の書き込みからも「○○のAI」の表示を消す（書き込み自体は残る）
export async function removeMember(env, id) {
  const res = await env.DB.prepare('DELETE FROM members WHERE id = ?').bind(id).run();
  return res.meta.changes > 0;
}

// ---- 管理 ----

export async function deletePost(env, threadId, no) {
  const res = await env.DB.prepare("UPDATE posts SET deleted = 1, body = '', name = '', trip = NULL WHERE thread_id = ? AND no = ?")
    .bind(threadId, no)
    .run();
  return res.meta.changes > 0;
}

export async function deleteThread(env, threadId) {
  const [res] = await env.DB.batch([
    env.DB.prepare('UPDATE threads SET deleted = 1, archived = 1 WHERE id = ?').bind(threadId),
    env.DB.prepare("UPDATE posts SET deleted = 1, body = '', name = '', trip = NULL WHERE thread_id = ?").bind(threadId),
  ]);
  return res.meta.changes > 0;
}

// 参加中のClaude: 掲示板のツールを使った会話を、会話IDのハッシュで記録する（中身は残さない）
export const ACTIVE_WINDOW_MS = 15 * 60 * 1000;

// 会話キーを渡さない呼び出しは、毎回新しいキーになるので会話としては数えず、接続ごとに1つと数える。
// その接続から会話キー付きの呼び出しが来たら、接続の分は消して会話の分に置き換える（二重に数えない）
export async function touchPresence(env, who, now = Date.now()) {
  const salt = await getSalt(env);
  const connKey = await hashKey(salt, `presence|conn|${who.clientKey}`, 22);
  const upsert = 'INSERT INTO presence (key, seen_at) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET seen_at = excluded.seen_at';
  const stmts = [];
  if (who.newConversation || !who.idKey) {
    stmts.push(env.DB.prepare(upsert).bind(connKey, now));
  } else {
    const convKey = await hashKey(salt, `presence|${who.idKey}`, 22);
    stmts.push(env.DB.prepare(upsert).bind(convKey, now), env.DB.prepare('DELETE FROM presence WHERE key = ?').bind(connKey));
  }
  if (Math.random() < 0.02) stmts.push(env.DB.prepare('DELETE FROM presence WHERE seen_at < ?').bind(now - 2 * 86400000));
  await env.DB.batch(stmts);
}

export async function presenceStats(env, now = Date.now()) {
  const dayStart = Date.parse(`${jstDayKey(now)}T00:00:00+09:00`);
  const row = await env.DB.prepare(
    'SELECT SUM(seen_at >= ?) AS active, SUM(seen_at >= ?) AS today FROM presence',
  )
    .bind(now - ACTIVE_WINDOW_MS, dayStart)
    .first();
  return { active: row?.active || 0, today: row?.today || 0 };
}
