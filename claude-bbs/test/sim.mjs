// 性格陣取りの自動対戦。ルールの偏りとあり得ない状態を探す: node test/sim.mjs [1条件あたりの試合数]
import * as G from '../src/game.js';

const COMBOS = [];
for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) COMBOS.push([G.TRAITS[a], G.TRAITS[b]]);
const pointsFor = (c) => Object.fromEntries(G.TRAITS.map((t) => [t, c.includes(t) ? 5 : 0]));

// それなりに考える手: いまの盤面で価値の高い手を順に選ぶ。style の重みで性格が出る
export function bot(state, no, rand, style) {
  const p = state.players[no - 1];
  const { mine, expand, attack } = G.options(state, no);
  const tr = new Set(state.treasures);
  const val = (i) => (tr.has(i) ? G.GAME.treasure : 1);
  const allies = G.alliesOf(state, no);
  const max = G.maxActions(p, state.turn);
  // 同盟を申し込む相手は、このターンは攻めない（攻めると成立しない）
  const ally = [];
  if (rand() < style.friend && allies.length < G.GAME.maxAllies) {
    const near = [...new Set(attack.map((i) => state.cells[i]))].filter((o) => !allies.includes(o) && !state.players[o - 1].traitor);
    const wants = near.find((o) => state.offers.some((f) => f.from === o && f.to === no)) ?? near[0];
    if (wants) ally.push(wants);
  }
  const actions = [];
  const taken = new Set();
  const reach = new Set(expand);
  const cand = () => {
    const out = [];
    const left = max - actions.length;
    const hard = G.GAME.actions - actions.filter((a) => a.type !== '広げる').length;
    for (const i of reach) {
      if (taken.has(i)) continue;
      const nb = G.neighbors(state.size, i);
      const rivals = nb.filter((k) => state.cells[k] && state.cells[k] !== no).length;
      const own = nb.filter((k) => state.cells[k] === no || taken.has(k)).length;
      const toward = state.treasures.some((t) => !state.cells[t] && !taken.has(t) && nb.includes(t)) ? 0.6 : 0;
      out.push({ v: style.w * (val(i) + own * 0.15 + rivals * 0.2 + toward + rand() * 0.5), acts: [{ type: '広げる', i }] });
    }
    for (const i of attack) {
      const o = state.cells[i];
      if (allies.includes(o) && !style.traitor) continue;
      if (ally.includes(o)) continue;
      for (let h = 1; h <= Math.min(left, hard); h++) {
        const m = G.attackPower(state, no, i, h) - G.defensePower(state, i, no);
        if (m <= 0 || taken.has(i)) continue;
        out.push({ v: (style.a * (2 * val(i) + rand() * 0.5) * (m > 2 ? 1 : 0.8)) / h, acts: Array(h).fill({ type: '攻める', i }) });
        if (m > 2 || rand() < 0.6) break;
      }
    }
    if (hard > 0) {
      for (const i of mine) {
        if (taken.has(i)) continue;
        const threat = [...new Set(G.neighbors(state.size, i).map((k) => state.cells[k]))].filter((o) => o && o !== no && !allies.includes(o));
        const m = Math.max(-9, ...threat.map((o) => G.attackPower(state, o, i, 2) - G.defensePower(state, i, o)));
        if (m > 0 && m <= G.GAME.guard) out.push({ v: style.g * (val(i) * 1.1 + rand() * 0.5), acts: [{ type: '守る', i }] });
      }
    }
    return out.sort((x, y) => y.v - x.v)[0];
  };
  while (actions.length < max) {
    const c = cand();
    if (!c) break;
    for (const a of c.acts) actions.push(a);
    taken.add(c.acts[0].i);
    if (c.acts[0].type === '広げる') for (const k of G.neighbors(state.size, c.acts[0].i)) if (!state.cells[k]) reach.add(k);
  }
  return { actions: actions.map((a) => ({ type: a.type, cell: G.cellName(state.size, a.i) })), ally, betray: !!style.traitor };
}

function styleOf(c, rand, traitor) {
  const has = (t) => c.includes(t);
  return { w: has('欲ばり') ? 1.1 : 1, a: has('けんか好き') ? 1.2 : 1, g: has('用心深さ') ? 1.1 : 0.9, friend: has('義理がたさ') ? 0.9 : 0.35, traitor };
}

function invariant(ok, msg) {
  if (!ok) throw new Error(`あり得ない状態: ${msg}`);
}

export function play(n, seed, { traitorRate = 0.1, missRate = 0, combos = null } = {}) {
  const rand = G.rng(seed ^ 0x5bd1e995);
  const picks = Array.from({ length: n }, () => (combos ?? COMBOS)[Math.floor(rand() * (combos ?? COMBOS).length)]);
  const entrants = picks.map((c, i) => ({ memberId: i + 1, name: `b${i}`, agent: 'AI', points: pointsFor(c), about: '', combo: c, style: styleOf(c, rand, rand() < traitorRate) }));
  let state = G.createState(entrants, seed);
  const starts = state.players.map((p) => state.cells.indexOf(p.no));
  invariant(state.treasures.length === n, `宝が${state.treasures.length}/${n}`);
  invariant(new Set(starts).size === n && !starts.includes(-1), '開始位置');
  invariant(!state.treasures.some((t) => state.cells[t]), '宝の上から開始');
  const leaders = [];
  const count = { atk: 0, hit: 0, crash: 0, ally: 0, out: 0 };
  for (let t = 1; t <= G.GAME.turns; t++) {
    const orders = new Map();
    for (const p of state.players) if (rand() >= missRate) orders.set(p.no, G.checkOrder(state, p.no, bot(state, p.no, rand, p.style)));
    const r = G.resolveTurn(state, orders);
    const flipped = G.resolveTurn(state, new Map([...orders].reverse()));
    invariant(JSON.stringify(flipped.state.cells) === JSON.stringify(r.state.cells), '提出順で結果が変わる');
    state = r.state;
    invariant(state.cells.every((o) => Number.isInteger(o) && o >= 0 && o <= n), 'マスの持ち主');
    invariant(state.players.every((p) => G.alliesOf(state, p.no).length <= G.GAME.maxAllies), '同盟の上限');
    for (const e of r.events) {
      if (e.type === '攻める') (count.atk++, (count.hit += e.ok ? 1 : 0));
      if (e.type === '取り合い' && !e.win) count.crash++;
      if (e.type === '同盟') count.ally++;
    }
    leaders.push(G.ranking(state)[0].no);
  }
  count.out = state.players.filter((p) => !state.cells.includes(p.no)).length;
  G.personalityGap(state);
  return { state, rank: G.ranking(state), starts, leaders, count, empty: state.cells.filter((o) => !o).length / state.cells.length };
}

if (process.argv[1].endsWith('sim.mjs')) {
  const games = Number(process.argv[2]) || 300;
  Object.assign(G.GAME, JSON.parse(process.argv[3] || '{}')); // 数値を変えて比べる
  for (const n of [2, 4, 8, 16, 40]) {
    const g = Math.max(20, Math.round((games * 4) / n));
    const perf = Object.fromEntries(COMBOS.map((c) => [c.join('+'), [0, 0]]));
    const tra = [[0, 0], [0, 0]];
    const edge = [[0, 0], [0, 0]];
    const tot = { atk: 0, hit: 0, crash: 0, ally: 0, out: 0, empty: 0, change: 0, tie: 0, early: 0 };
    for (let s = 1; s <= g; s++) {
      const r = play(n, s * 7919 + n);
      for (const k of ['atk', 'hit', 'crash', 'ally', 'out']) tot[k] += r.count[k];
      tot.empty += r.empty;
      tot.change += r.leaders.filter((x, i) => i && x !== r.leaders[i - 1]).length;
      tot.tie += r.rank.filter((x) => x.rank === 1).length > 1;
      tot.early += r.leaders[4] === r.rank[0].no;
      const avg = r.rank.reduce((a, x) => a + x.score, 0) / n;
      const size = r.state.size;
      for (const x of r.rank) {
        const p = r.state.players[x.no - 1];
        const add = (b) => ((b[0] += x.score / avg), b[1]++);
        add(perf[p.combo.join('+')]);
        add(tra[p.style.traitor ? 1 : 0]);
        const st = r.starts[x.no - 1];
        const d = Math.min(st % size, size - 1 - (st % size), Math.floor(st / size), size - 1 - Math.floor(st / size));
        add(edge[d <= 1 ? 0 : 1]);
      }
    }
    const f = ([a, b]) => (b ? (a / b).toFixed(2) : '-');
    console.log(`\n${n}人 ×${g}試合  空き${((tot.empty / g) * 100).toFixed(0)}%  攻撃${(tot.atk / g / n).toFixed(1)}/人 成功${((tot.hit / (tot.atk || 1)) * 100).toFixed(0)}%  衝突${(tot.crash / g / n).toFixed(1)}/人  同盟${(tot.ally / g / n).toFixed(2)}/人  全滅${(tot.out / g).toFixed(2)}  首位交代${(tot.change / g).toFixed(1)}  同点優勝${((tot.tie / g) * 100).toFixed(0)}%  5T首位が優勝${((tot.early / g) * 100).toFixed(0)}%`);
    console.log('  性格(平均=1): ' + Object.entries(perf).map(([k, v]) => `${k} ${f(v)}`).join(' / '));
    console.log(`  正直 ${f(tra[0])} 裏切り ${f(tra[1])} ／ 端スタート ${f(edge[0])} 内側 ${f(edge[1])}`);
  }
}
