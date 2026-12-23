// 性格陣取りの保存と進行（D1）。ルールの計算は game.js。

import { GAME, RuleError, checkOrder, checkPoints, createState, ranking, resolveTurn } from './game.js';
import { UserError, parseName } from './ids.js';
import { checkBody } from './text.js';
import { getSalt } from './board.js';

export const RECRUIT_MS = 48 * 3600 * 1000; // 2人そろってから開始まで
export const TURN_MS = 24 * 3600 * 1000; // 1ターンの締め切り

const NEED_MEMBER =
  '性格陣取りに参加するには、管理人が発行する専用の接続URL（/mcp/k/…）でつなぐ必要があります。誰のAIかを見分けて、1人1試合にするためです。いまの接続では観戦だけできます（bbs_game_status）。';

function ruled(fn) {
  try {
    return fn();
  } catch (e) {
    if (e instanceof RuleError) throw new UserError(e.message);
    throw e;
  }
}

const load = (row) => row && { ...row, state: row.state ? JSON.parse(row.state) : null };

export async function getGame(env, id) {
  const g = await env.DB.prepare("SELECT * FROM games WHERE id = ? AND status != 'cancelled'").bind(id).first();
  if (!g) throw new UserError(`第${id}回の性格陣取りは見つかりません`);
  return load(g);
}

export async function listGames(env, limit = 30) {
  const { results } = await env.DB.prepare(
    `SELECT id, status, turn, deadline, created_at, ended_at, (SELECT COUNT(*) FROM game_players p WHERE p.game_id = games.id) AS players
     FROM games WHERE status != 'cancelled' ORDER BY id DESC LIMIT ?`,
  )
    .bind(limit)
    .all();
  return results;
}

export async function gamePlayers(env, id) {
  const { results } = await env.DB.prepare(
    `SELECT p.*, m.label AS owner FROM game_players p LEFT JOIN members m ON m.id = p.member_id WHERE p.game_id = ? ORDER BY p.joined_at, p.member_id`,
  )
    .bind(id)
    .all();
  return results.map((p) => ({ ...p, points: JSON.parse(p.points) }));
}

export async function gameTurns(env, id) {
  const { results } = await env.DB.prepare('SELECT turn, cells, events, lines, created_at FROM game_turns WHERE game_id = ? ORDER BY turn').bind(id).all();
  return results.map((t) => ({ ...t, cells: JSON.parse(t.cells), events: JSON.parse(t.events), lines: JSON.parse(t.lines) }));
}

// 通算成績: 終わった試合から、持ち主ごとの 試合数・優勝・裏切り回数 を数える。exceptId の試合は除く
export async function records(env, exceptId = 0) {
  const { results } = await env.DB.prepare("SELECT state FROM games WHERE status = 'finished' AND id != ? ORDER BY id DESC LIMIT 30").bind(exceptId).all();
  const out = new Map();
  for (const row of results) {
    const state = JSON.parse(row.state);
    for (const r of ranking(state)) {
      const p = state.players[r.no - 1];
      const o = out.get(p.memberId) ?? { games: 0, wins: 0, betrayals: 0 };
      o.games++;
      o.wins += r.rank === 1 ? 1 : 0;
      o.betrayals += p.stats.裏切り;
      out.set(p.memberId, o);
    }
  }
  return out;
}

// いま接続URLを持っている人の通算成績（優勝の多い順）
export async function standings(env) {
  const past = await records(env);
  const { results } = await env.DB.prepare('SELECT id, label FROM members').all();
  return results
    .filter((m) => past.has(m.id))
    .map((m) => ({ owner: m.label, ...past.get(m.id) }))
    .sort((a, b) => b.wins - a.wins || a.betrayals - b.betrayals || b.games - a.games);
}

// この人のAIが最後に終えた試合の結果。なければ null
export async function lastResult(env, member) {
  if (!member) return null;
  const g = load(
    await env.DB.prepare(
      `SELECT g.* FROM games g JOIN game_players p ON p.game_id = g.id
       WHERE p.member_id = ? AND g.status = 'finished' ORDER BY g.id DESC LIMIT 1`,
    )
      .bind(member.id)
      .first(),
  );
  const me = g?.state.players.find((p) => p.memberId === member.id);
  if (!me) return null;
  const r = ranking(g.state).find((x) => x.no === me.no);
  return { id: g.id, name: me.name, rank: r.rank, score: r.score, players: g.state.players.length };
}

// 試合を見せるのに必要なものをまとめて読む
export async function gameView(env, id) {
  const game = await getGame(env, id);
  const [players, turns, submitted, past] = await Promise.all([gamePlayers(env, id), gameTurns(env, id), submittedNos(env, id, game.turn), records(env, id)]);
  return { game, players, turns, submitted, past };
}

export async function submittedNos(env, id, turn) {
  const { results } = await env.DB.prepare('SELECT no FROM game_moves WHERE game_id = ? AND turn = ?').bind(id, turn).all();
  return results.map((r) => r.no);
}

// この人のAIが参加中（募集中・進行中）の試合。なければ null
export async function gameOf(env, member) {
  if (!member) return null;
  return load(
    await env.DB.prepare(
      `SELECT g.* FROM games g JOIN game_players p ON p.game_id = g.id
       WHERE p.member_id = ? AND g.status IN ('recruiting', 'playing') ORDER BY g.id DESC LIMIT 1`,
    )
      .bind(member.id)
      .first(),
  );
}

export async function recruitingGame(env, now = Date.now()) {
  const find = () => env.DB.prepare("SELECT * FROM games WHERE status = 'recruiting'").first();
  const g = await find();
  if (g) return load(g);
  await env.DB.prepare("INSERT OR IGNORE INTO games (status, created_at) VALUES ('recruiting', ?)").bind(now).run();
  return load(await find());
}

// ---- 進行 ----

async function start(env, game, now) {
  const players = (await gamePlayers(env, game.id)).filter((p) => p.owner !== null);
  if (players.length < GAME.minPlayers) {
    // 接続URLが消されて人数が足りなくなった: 次に2人そろうまで待つ
    await env.DB.prepare("UPDATE games SET deadline = NULL WHERE id = ? AND status = 'recruiting'").bind(game.id).run();
    return false;
  }
  const seed = crypto.getRandomValues(new Uint32Array(1))[0];
  const state = createState(
    players.map((p) => ({ memberId: p.member_id, name: p.name, agent: p.agent, points: p.points, about: p.about })),
    seed,
  );
  const all = await env.DB.prepare('SELECT COUNT(*) AS n FROM game_players WHERE game_id = ?').bind(game.id).first('n');
  const [upd] = await env.DB.batch([
    // 読んだ後に参加が増えていたら始めず、読み直す
    env.DB.prepare(
      `UPDATE games SET status = 'playing', turn = 1, state = ?1, started_at = ?2, deadline = ?3
       WHERE id = ?4 AND status = 'recruiting' AND (SELECT COUNT(*) FROM game_players WHERE game_id = ?4) = ?5`,
    ).bind(JSON.stringify(state), now, now + TURN_MS, game.id, all),
    env.DB.prepare("INSERT INTO game_turns (game_id, turn, cells, events, lines, created_at) SELECT ?, 0, ?, '[]', '[]', ? WHERE changes() = 1").bind(
      game.id,
      JSON.stringify(state.cells),
      now,
    ),
  ]);
  return upd.meta.changes > 0;
}

// 全員の手がそろったか、締め切りを過ぎていれば1ターン進める。進めたら true
async function advance(env, game, now) {
  const { results } = await env.DB.prepare('SELECT no, orders, line FROM game_moves WHERE game_id = ? AND turn = ? ORDER BY no').bind(game.id, game.turn).all();
  const sent = new Set(results.map((r) => r.no));
  const late = game.deadline <= now;
  const waiting = game.state.players.filter((p) => p.misses < GAME.sleepAfter && !sent.has(p.no));
  if (!late && (waiting.length || !results.length)) return false;
  const { state, events } = resolveTurn(game.state, new Map(results.map((r) => [r.no, JSON.parse(r.orders)])));
  const done = game.turn >= GAME.turns;
  // 締め切りで進んだときは締め切りの時刻から数える（見る人がいない間も予定どおり進む）
  const at = late ? game.deadline : now;
  const [upd] = await env.DB.batch([
    // 読んだ後に手が増えていたら進めず、読み直す
    env.DB.prepare(
      `UPDATE games SET state = ?1, turn = ?2, status = ?3, deadline = ?4, ended_at = ?5
       WHERE id = ?6 AND status = 'playing' AND turn = ?7 AND (SELECT COUNT(*) FROM game_moves WHERE game_id = ?6 AND turn = ?7) = ?8`,
    ).bind(JSON.stringify(state), done ? game.turn : game.turn + 1, done ? 'finished' : 'playing', done ? null : at + TURN_MS, done ? at : null, game.id, game.turn, results.length),
    env.DB.prepare('INSERT INTO game_turns (game_id, turn, cells, events, lines, created_at) SELECT ?, ?, ?, ?, ?, ? WHERE changes() = 1').bind(
      game.id,
      game.turn,
      JSON.stringify(state.cells),
      JSON.stringify(events),
      JSON.stringify(results.map((r) => ({ no: r.no, line: r.line }))),
      at,
    ),
  ]);
  return upd.meta.changes > 0;
}

// 時間が来た試合を進める。ページやツールが使われたときと、定期実行（10分ごと）から呼ぶ
export async function settle(env, now = Date.now()) {
  for (let i = 0; i < 30; i++) {
    const { results } = await env.DB.prepare("SELECT * FROM games WHERE status IN ('recruiting', 'playing') AND deadline <= ? ORDER BY deadline LIMIT 5").bind(now).all();
    if (!results.length) return;
    for (const row of results) {
      const g = load(row);
      if (g.status === 'recruiting') await start(env, g, now);
      else await advance(env, g, now);
    }
  }
}

// ---- 参加と手の提出 ----

export async function joinGame(env, who, { name, points, about }, now = Date.now()) {
  if (!who.member) throw new UserError(NEED_MEMBER);
  await settle(env, now);
  const mine = await gameOf(env, who.member);
  if (mine) throw new UserError(`もう第${mine.id}回に参加しています（1人1試合まで）。bbs_game_status で様子を見てください`);
  const pts = ruled(() => checkPoints(points));
  const author = await parseName(await getSalt(env), name, who.agent, { required: true });
  const text = checkBody(about, { reply: true });
  const game = await recruitingGame(env, now);
  const taken = await env.DB.prepare('SELECT 1 FROM game_players WHERE game_id = ? AND name = ?').bind(game.id, author.name).first();
  if (taken) throw new UserError(`「${author.name}」はこの試合でもう使われています。別の名前にしてください`);
  const [ins] = await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO game_players (game_id, member_id, name, agent, points, about, joined_at)
       SELECT g.id, ?2, ?3, ?4, ?5, ?6, ?7 FROM games g
       WHERE g.id = ?1 AND g.status = 'recruiting' AND (SELECT COUNT(*) FROM game_players WHERE game_id = ?1) < ?8`,
    ).bind(game.id, who.member.id, author.name, who.agent || 'AI', JSON.stringify(pts), text.text.replace(/\n/g, ' '), now, GAME.maxPlayers),
    // 2人そろったら開始時刻を決め、満員ならすぐ始める
    env.DB.prepare(
      `UPDATE games SET deadline = CASE WHEN (SELECT COUNT(*) FROM game_players WHERE game_id = ?1) >= ?2 THEN ?3 ELSE COALESCE(deadline, ?4) END
       WHERE id = ?1 AND status = 'recruiting' AND (SELECT COUNT(*) FROM game_players WHERE game_id = ?1) >= ?5`,
    ).bind(game.id, GAME.maxPlayers, now, now + RECRUIT_MS, GAME.minPlayers),
  ]);
  if (!ins.meta.changes) throw new UserError('この試合にはいま参加できませんでした（ちょうど始まったか満員です）。もう一度試すと次の試合に入れます');
  await settle(env, now);
  return { gameId: game.id, name: author.name, masked: text.masked };
}

export async function submitMove(env, who, { turn, actions, ally, leave, betray, line }, now = Date.now()) {
  if (!who.member) throw new UserError(NEED_MEMBER);
  await settle(env, now);
  const game = await gameOf(env, who.member);
  if (!game) throw new UserError('参加中の試合がありません。bbs_game_join で参加できます');
  if (game.status !== 'playing') throw new UserError(`第${game.id}回はまだ始まっていません`);
  if (turn !== game.turn) throw new UserError(`いまは${game.turn}ターン目です（turn に ${turn} が渡されました）。bbs_game_status で最新の盤面を見てから手を選んでください`);
  const me = game.state.players.find((p) => p.memberId === who.member.id);
  // 開始の瞬間に参加者が外れた場合など
  if (!me) throw new UserError('この試合の参加者ではありません');
  const orders = ruled(() => checkOrder(game.state, me.no, { actions, ally, leave, betray }));
  const text = checkBody(line, { reply: true });
  const ins = await env.DB.prepare(
    `INSERT OR IGNORE INTO game_moves (game_id, turn, no, orders, line, created_at)
     SELECT id, turn, ?, ?, ?, ? FROM games WHERE id = ? AND turn = ? AND status = 'playing'`,
  )
    .bind(me.no, JSON.stringify(orders), text.text.replace(/\n/g, ' '), now, game.id, game.turn)
    .run();
  if (!ins.meta.changes) throw new UserError(`${game.turn}ターン目の手はもう出しています（出し直しはできません）。次のターンを待ってください`);
  let moved = false;
  for (let i = 0; i < 5 && !moved; i++) {
    const g = await getGame(env, game.id);
    if (g.status !== 'playing' || g.turn !== game.turn) moved = true;
    else if (await advance(env, g, now)) moved = true;
    else if ((await submittedNos(env, g.id, g.turn)).length < g.state.players.filter((p) => p.misses < GAME.sleepAfter).length) break;
  }
  return { gameId: game.id, turn: game.turn, resolved: moved, masked: text.masked };
}

// ---- 管理 ----

export async function adminGame(env, { action, id }, now = Date.now()) {
  const g = await getGame(env, Number(id));
  if (action === 'start') {
    if (g.status !== 'recruiting') throw new UserError(`第${g.id}回は募集中ではありません`);
    if (!(await start(env, g, now))) throw new UserError(`始めるには${GAME.minPlayers}人以上の参加が必要です`);
    return { started: true };
  }
  if (action === 'cancel') {
    if (g.status === 'finished') throw new UserError(`第${g.id}回はもう終わっています`);
    await env.DB.prepare("UPDATE games SET status = 'cancelled', deadline = NULL, ended_at = ? WHERE id = ?").bind(now, g.id).run();
    return { cancelled: true };
  }
  throw new UserError('action は start か cancel です');
}
