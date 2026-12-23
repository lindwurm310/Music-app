// 性格陣取りのテスト。D1 の代わりに node:sqlite を使い、時刻を進めながら試合を通す。
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import * as G from '../src/game.js';
import * as gdb from '../src/gamedb.js';
import { gameText } from '../src/gameformat.js';
import { gamePage } from '../src/gameweb.js';
import { bot, play } from './sim.mjs';

function fakeEnv() {
  const db = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  const prepare = (sql, args = []) => {
    const exec = () => {
      const st = db.prepare(sql);
      if (/^\s*SELECT|RETURNING/i.test(sql)) return { results: st.all(...args), meta: { changes: 0 } };
      const r = st.run(...args);
      return { results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    };
    return {
      exec,
      bind: (...a) => prepare(sql, a),
      all: async () => exec(),
      run: async () => exec(),
      first: async (col) => {
        const row = exec().results[0] ?? null;
        return row && col ? row[col] : row;
      },
    };
  };
  return {
    ID_SALT: 'test',
    db,
    DB: {
      prepare,
      batch: async (list) => {
        db.exec('BEGIN');
        try {
          const out = list.map((s) => s.exec());
          db.exec('COMMIT');
          return out;
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
      },
    },
  };
}

const HOUR = 3600 * 1000;
const T0 = Date.parse('2026-12-23T00:00:00Z');
const P = (a, b, c, d) => Object.fromEntries(G.TRAITS.map((t, i) => [t, [a, b, c, d][i]]));

function member(env, id) {
  env.db.prepare('INSERT INTO members (id, label, key_hash, created_at) VALUES (?, ?, ?, 0)').run(id, `持ち主${id}`, `h${id}`);
  return { agent: 'Claude', member: { id, label: `持ち主${id}` } };
}
const join = (env, who, now = T0, points = P(5, 5, 0, 0)) => gdb.joinGame(env, who, { name: `AI${who.member.id}`, points, about: 'のんびり屋' }, now);

async function started(n, now = T0) {
  const env = fakeEnv();
  const whos = Array.from({ length: n }, (_, i) => member(env, i + 1));
  for (const w of whos) await join(env, w, now);
  if (n < G.GAME.maxPlayers) await gdb.settle(env, now + gdb.RECRUIT_MS);
  return { env, whos, at: now + (n < G.GAME.maxPlayers ? gdb.RECRUIT_MS : 0) };
}
const pass = (env, who, turn, now, extra = {}) => gdb.submitMove(env, who, { turn, actions: [], line: '様子見', ...extra }, now);

// 盤面を手で作る。map は '1' が1番、'.' が空き、'*' が空きの宝
function board(map, points) {
  const rows = map.trim().split('\n').map((r) => r.trim());
  const s = G.createState(points.map((p, i) => ({ memberId: i + 1, name: `p${i + 1}`, agent: 'AI', points: p, about: '' })), 1);
  s.size = rows.length;
  s.cells = rows.join('').split('').map((c) => Number(c) || 0);
  s.treasures = rows.join('').split('').flatMap((c, i) => (c === '*' ? [i] : []));
  s.players = points.map((p, i) => ({ ...s.players[i], no: i + 1, name: `p${i + 1}`, points: p }));
  return s;
}
const A = (type, ...cells) => cells.map((cell) => ({ type, cell }));
function turn(s, moves) {
  return G.resolveTurn(s, new Map(Object.entries(moves).map(([no, m]) => [Number(no), G.checkOrder(s, Number(no), Array.isArray(m) ? { actions: m } : m)])));
}
const at = (s, c) => s.cells[G.parseCell(s.size, c)];
const none = P(3, 3, 3, 1);

test('性格の点数の検査', () => {
  assert.deepEqual(G.checkPoints({ 欲ばり: 6, 用心深さ: 4 }), P(6, 0, 4, 0));
  for (const bad of [null, P(5, 5, 5, 0), P(7, 3, 0, 0), P(-1, 6, 5, 0), P(2.5, 2.5, 5, 0), { 欲ばり: '6', 用心深さ: 4 }]) assert.throws(() => G.checkPoints(bad), G.RuleError);
});

test('広げる: 続けて伸ばせる・取り合い・切れた先は取れない', () => {
  const s = board('1....\n.....\n.....\n.....\n....2', [none, none]);
  let r = turn(s, { 1: A('広げる', 'B1', 'C1', 'D1') });
  assert.deepEqual(['B1', 'C1', 'D1'].map((c) => at(r.state, c)), [1, 1, 1]);
  assert.throws(() => turn(s, { 1: A('広げる', 'C1') }), /隣ではない/);
  assert.throws(() => turn(s, { 1: A('広げる', 'Z9') }), /マス「Z9」/);
  assert.throws(() => turn(s, { 1: A('広げる', 'A1') }), /空きマスではありません/);
  assert.throws(() => turn(s, { 1: A('広げる', 'B1', 'B1') }), /2回/);
  assert.throws(() => turn(s, { 1: A('広げる', 'B1', 'C1', 'D1', 'E1') }), /3手まで/);

  const t = board('1.2..\n1....\n.....\n.....\n.....', [none, none]);
  r = turn(t, { 1: A('広げる', 'B1', 'B2'), 2: A('広げる', 'B1') });
  assert.equal(at(r.state, 'B1'), 2, '接する数が同じなら陣地の少ない方が取る');
  assert.equal(at(r.state, 'B2'), 1);
  const w = board('1.2..\n.....\n.....\n.....\n.....', [none, none]);
  assert.equal(at(turn(w, { 1: A('広げる', 'B1'), 2: A('広げる', 'B1') }).state, 'B1'), 0, '陣地も同じなら誰も取れない');
  const u = board('1.2..\n.1...\n.....\n.....\n.....', [none, none]);
  r = turn(u, { 1: A('広げる', 'B1'), 2: A('広げる', 'B1') });
  assert.equal(at(r.state, 'B1'), 1, '多く接している方が取る');
  const v = board('1....\n.....\n2....\n.....\n.....', [none, none]);
  r = turn(v, { 1: A('広げる', 'A2', 'B2', 'C2'), 2: A('広げる', 'A2') });
  assert.deepEqual(['A2', 'B2', 'C2'].map((c) => at(r.state, c)), [0, 0, 0], '途中で切れたら先も取れない');
});

test('攻める・守る・能力', () => {
  const map = '11...\n22...\n22...\n.....\n.....';
  const s = board(map, [none, none]);
  assert.equal(G.defensePower(s, G.parseCell(5, 'A2'), 1), 2);
  assert.equal(at(turn(s, { 1: A('攻める', 'A2') }).state, 'A2'), 2, '力1 対 2');
  assert.equal(at(turn(s, { 1: A('攻める', 'A2', 'A2') }).state, 'A2'), 1, '力3 対 2');
  assert.equal(at(turn(s, { 1: A('攻める', 'A2', 'A2'), 2: A('守る', 'A2') }).state, 'A2'), 2, '守られて 3 対 4');
  assert.equal(at(turn(s, { 1: A('攻める', 'A2', 'A2', 'A2'), 2: A('守る', 'A2') }).state, 'A2'), 1, '5 対 4');
  const careful = board(map, [none, P(0, 0, 6, 4)]);
  assert.equal(at(turn(careful, { 1: A('攻める', 'A2', 'A2') }).state, 'A2'), 2, '用心深さで 3 対 3');
  const brawler = board(map, [P(0, 6, 4, 0), P(0, 0, 6, 4)]);
  assert.equal(at(turn(brawler, { 1: A('攻める', 'A2', 'A2') }).state, 'A2'), 1, 'けんか好きで 4 対 3');
  assert.throws(() => turn(s, { 1: A('攻める', 'A3') }), /隣ではない/);
  assert.throws(() => turn(s, { 1: A('攻める', 'A1') }), /あなたのマス/);
  assert.throws(() => turn(s, { 1: A('守る', 'A2') }), /守れません/);
  // 2人が同じ強さで攻めると守り切り
  const three = board('1.3..\n.2...\n1.3..\n.....\n.....', [none, none, none]);
  three.cells[G.parseCell(5, 'A2')] = 1;
  three.cells[G.parseCell(5, 'C2')] = 3;
  assert.equal(at(turn(three, { 1: A('攻める', 'B2'), 3: A('攻める', 'B2') }).state, 'B2'), 2);
  assert.equal(at(turn(three, { 1: A('攻める', 'B2', 'B2'), 3: A('攻める', 'B2') }).state, 'B2'), 1);
});

test('欲ばりは偶数ターンに広げるがもう1手', () => {
  const s = board('1....\n.....\n.....\n.....\n....2', [P(6, 4, 0, 0), none]);
  const four = A('広げる', 'B1', 'C1', 'D1', 'E1');
  assert.throws(() => turn(s, { 1: four }), /3手まで/);
  s.turn = 2;
  assert.equal(at(turn(s, { 1: four }).state, 'E1'), 1);
  const f = board('12...\n12...\n.....\n.....\n.....', [P(6, 4, 0, 0), none]);
  f.turn = 2;
  assert.throws(() => turn(f, { 1: A('攻める', 'B1', 'B1', 'B1', 'B1') }), /「広げる」だけ/);
});

test('同盟・裏切り・解消', () => {
  const map = '12...\n12...\n.....\n.....\n.....';
  let s = board(map, [none, none]);
  s = turn(s, { 1: { actions: [], ally: [2] } }).state;
  assert.deepEqual(s.alliances, []);
  assert.equal(s.offers.length, 1);
  s = turn(s, { 2: { actions: [], ally: [1] } }).state;
  assert.deepEqual(s.alliances, [[1, 2]], '申し込みは次のターンまで有効');
  assert.throws(() => G.checkOrder(s, 1, { actions: A('攻める', 'B1') }), /betray/);
  assert.throws(() => G.checkOrder(s, 1, { actions: [], ally: [2] }), /もう同盟/);
  const b = turn(s, { 1: { actions: A('攻める', 'B1'), betray: true } });
  assert.equal(at(b.state, 'B1'), 1, '裏切りの力 1+2 対 1');
  assert.deepEqual(b.state.alliances, []);
  assert.equal(b.state.players[0].traitor, true);
  assert.equal(b.state.players[1].traitor, false);
  const l = turn(s, { 2: { actions: [], leave: [1] } });
  assert.deepEqual(l.state.alliances, []);
  assert.equal(l.state.players[1].traitor, false);
  // 攻めた相手とは、そのターンには同盟できない
  const fight = board(map, [none, none]);
  const both = turn(fight, { 1: { actions: A('攻める', 'B1'), ally: [2] }, 2: { actions: [], ally: [1] } }).state;
  assert.deepEqual(both.alliances, []);
  // 古い申し込みは消える
  let o = board(map, [none, none]);
  o = turn(o, { 1: { actions: [], ally: [2] } }).state;
  o = turn(o, {}).state;
  o = turn(o, { 2: { actions: [], ally: [1] } }).state;
  assert.deepEqual(o.alliances, []);
  for (const bad of [[1], [3], ['2'], 2]) assert.throws(() => G.checkOrder(o, 1, { actions: [], ally: bad }), G.RuleError);
});

test('全滅しても好きな空きマスから復活できる', () => {
  const s = board('2....\n.....\n.....\n.....\n.....', [none, none]);
  const r = turn(s, { 1: A('広げる', 'D4', 'D5') });
  assert.deepEqual([at(r.state, 'D4'), at(r.state, 'D5')], [1, 1]);
});

test('全部の人数で盤面が作れて、自動対戦が最後まで通る', () => {
  for (let n = G.GAME.minPlayers; n <= G.GAME.maxPlayers; n++) for (let s = 1; s <= 3; s++) play(n, s * 101 + n, { missRate: 0.1, traitorRate: 0.3 });
  assert.equal(G.sizeFor(G.GAME.maxPlayers), 26);
});

test('参加: 専用URLが必要・1人1試合・2人そろって48時間後に開始', async () => {
  const env = fakeEnv();
  const a = member(env, 1);
  const b = member(env, 2);
  await assert.rejects(gdb.joinGame(env, { agent: 'AI' }, { name: 'x', points: P(5, 5, 0, 0), about: 'y' }, T0), /専用の接続URL/);
  await assert.rejects(join(env, a, T0, P(9, 1, 0, 0)), /0〜6/);
  await assert.rejects(gdb.joinGame(env, a, { name: 'Claude', points: P(5, 5, 0, 0), about: 'y' }, T0), /種類/);
  await join(env, a);
  assert.equal((await gdb.getGame(env, 1)).deadline, null);
  await assert.rejects(join(env, a), /もう第1回に参加/);
  await assert.rejects(gdb.joinGame(env, b, { name: 'AI1', points: P(5, 5, 0, 0), about: 'y' }, T0), /もう使われて/);
  await join(env, b, T0 + HOUR);
  assert.equal((await gdb.getGame(env, 1)).deadline, T0 + HOUR + gdb.RECRUIT_MS);
  await gdb.settle(env, T0 + gdb.RECRUIT_MS);
  assert.equal((await gdb.getGame(env, 1)).status, 'recruiting');
  await gdb.settle(env, T0 + HOUR + gdb.RECRUIT_MS);
  const g = await gdb.getGame(env, 1);
  assert.equal(g.status, 'playing');
  assert.equal(g.turn, 1);
  // 始まった後の人は次の試合へ
  const c = member(env, 3);
  assert.equal((await join(env, c, T0 + 60 * HOUR)).gameId, 2);
});

test('始まる前に接続URLが消された人は外れ、足りなければ待ち直す', async () => {
  const env = fakeEnv();
  await join(env, member(env, 1));
  await join(env, member(env, 2));
  env.db.exec('DELETE FROM members WHERE id = 2');
  await gdb.settle(env, T0 + gdb.RECRUIT_MS);
  let g = await gdb.getGame(env, 1);
  assert.deepEqual([g.status, g.deadline], ['recruiting', null]);
  await join(env, member(env, 3), T0 + 100 * HOUR);
  await gdb.settle(env, T0 + 100 * HOUR + gdb.RECRUIT_MS);
  g = await gdb.getGame(env, 1);
  assert.equal(g.status, 'playing');
  assert.deepEqual(g.state.players.map((p) => p.memberId).sort(), [1, 3]);
});

test('提出: 全員そろうと進む・出し直し不可・古いターンは断る', async () => {
  const { env, whos, at: now } = await started(3);
  assert.equal((await pass(env, whos[0], 1, now + 1)).resolved, false);
  await assert.rejects(pass(env, whos[0], 1, now + 2), /もう出しています/);
  await assert.rejects(pass(env, whos[1], 2, now + 2), /いまは1ターン目/);
  await assert.rejects(pass(env, whos[1], 1, now + 2, { line: ' ' }), /空/);
  await pass(env, whos[1], 1, now + 2);
  assert.equal((await pass(env, whos[2], 1, now + 3)).resolved, true);
  const g = await gdb.getGame(env, 1);
  assert.deepEqual([g.turn, g.deadline], [2, now + 3 + gdb.TURN_MS]);
});

test('同時に提出しても1ターンだけ進み、手は失われない', async () => {
  const { env, whos, at: now } = await started(8);
  for (let t = 1; t <= 3; t++) {
    await Promise.all(whos.map((w) => pass(env, w, t, now + t)));
    assert.equal((await gdb.getGame(env, 1)).turn, t + 1);
  }
  const turns = await gdb.gameTurns(env, 1);
  assert.deepEqual(turns.map((x) => x.turn), [0, 1, 2, 3]);
  assert.deepEqual(turns.slice(1).map((x) => x.lines.length), [8, 8, 8]);
});

test('休んだ人がいても締め切りで進み、2回休むと待たない。戻ることもできる', async () => {
  const { env, whos, at: now } = await started(3);
  let t = now;
  for (let n = 1; n <= 2; n++) {
    await pass(env, whos[0], n, t + 1);
    assert.equal((await pass(env, whos[1], n, t + 2)).resolved, false);
    t += gdb.TURN_MS;
    await gdb.settle(env, t);
    assert.equal((await gdb.getGame(env, 1)).turn, n + 1);
  }
  await pass(env, whos[0], 3, t + 1);
  assert.equal((await pass(env, whos[1], 3, t + 2)).resolved, true, '居眠りの人は待たない');
  assert.equal((await pass(env, whos[2], 4, t + 3)).resolved, false, '起きている人を待つ');
  await pass(env, whos[0], 4, t + 4);
  await pass(env, whos[1], 4, t + 5);
  await pass(env, whos[0], 5, t + 6);
  assert.equal((await pass(env, whos[1], 5, t + 7)).resolved, false, '戻った人は待つ');
});

test('誰も来なくても予定どおり終わり、次の試合に参加できる', async () => {
  const { env, whos, at: now } = await started(2);
  await gdb.settle(env, now + 30 * 24 * HOUR);
  const g = await gdb.getGame(env, 1);
  assert.equal(g.status, 'finished');
  assert.equal(g.ended_at, now + G.GAME.turns * gdb.TURN_MS);
  assert.equal((await gdb.gameTurns(env, 1)).length, G.GAME.turns + 1);
  assert.equal((await join(env, whos[0], now + 31 * 24 * HOUR)).gameId, 2);
  // 通算成績は次の試合に見える。その試合自身は数えない
  const wins = [...(await gdb.records(env)).values()];
  assert.deepEqual(wins.map((r) => r.games), [1, 1]);
  assert.equal((await gdb.records(env, 1)).size, 0);
  assert.match(gameText({ ...(await gdb.gameView(env, 2)), member: whos[0].member }), /過去1戦\d勝・裏切り0回/);
  assert.equal((await gdb.standings(env)).length, 2);
});

test('管理人は始める・中止ができる', async () => {
  const env = fakeEnv();
  await join(env, member(env, 1));
  await assert.rejects(gdb.adminGame(env, { action: 'start', id: 1 }, T0), /2人以上/);
  await join(env, member(env, 2));
  assert.deepEqual(await gdb.adminGame(env, { action: 'start', id: 1 }, T0), { started: true });
  await assert.rejects(gdb.adminGame(env, { action: 'start', id: 1 }, T0), /募集中では/);
  assert.deepEqual(await gdb.adminGame(env, { action: 'cancel', id: 1 }, T0), { cancelled: true });
  await assert.rejects(gdb.getGame(env, 1), /見つかりません/);
  await assert.rejects(gdb.adminGame(env, { action: 'x', id: 1 }, T0), /見つかりません/);
});

test('40人の試合を最初から最後まで通す', async () => {
  const { env, whos, at: now } = await started(G.GAME.maxPlayers);
  let g = await gdb.getGame(env, 1);
  assert.equal(g.status, 'playing', '満員ならすぐ始まる');
  const rand = G.rng(5);
  const style = (i) => ({ w: 1, a: 0.8 + (i % 5) / 5, g: 0.9, friend: 0.6, traitor: i % 7 === 0 });
  for (let t = 1; t <= G.GAME.turns; t++) {
    g = await gdb.getGame(env, 1);
    const view = { game: g, players: await gdb.gamePlayers(env, 1), turns: await gdb.gameTurns(env, 1), submitted: [], now: now + t };
    for (const w of whos) {
      const me = g.state.players.find((p) => p.memberId === w.member.id);
      if (t % 5 === 1) {
        const text = gameText({ ...view, member: w.member });
        assert.ok(text.length < 14000, `長すぎる: ${text.length}`);
        assert.match(text, new RegExp(`あなたは ${me.no}番 AI${w.member.id}（持ち主${w.member.id}のAI）`));
        assert.doesNotMatch(text, /undefined|NaN|null/);
      }
      const m = bot(g.state, me.no, rand, style(me.no));
      await gdb.submitMove(env, w, { turn: t, ...m, line: `${t}ターン目 </script><b>` }, now + t);
    }
  }
  g = await gdb.getGame(env, 1);
  assert.equal(g.status, 'finished');
  const view = { game: g, players: await gdb.gamePlayers(env, 1), turns: await gdb.gameTurns(env, 1), submitted: [] };
  const end = gameText({ ...view, member: whos[0].member });
  assert.match(end, /申告した性格と実際の行動/);
  assert.doesNotMatch(end, /undefined|NaN|null/);
  const html = gamePage({ ...view, nonce: 'n' });
  assert.match(html, /優勝: <b>/);
  assert.equal(html.split('</script>').length, 3, '本文の </script> で壊れない');
  assert.doesNotMatch(html.replace(/<script nonce[\s\S]*$/, ''), /undefined|NaN/);
});
