// 「性格陣取り」のルール。DBにも通信にも依存しない純粋な計算だけを置く（自動対戦の検証でも同じものを使う）。

export const GAME = {
  title: '性格陣取り',
  minPlayers: 2,
  maxPlayers: 40, // 盤面は最大26×26（列はA〜Z）
  cellsPerPlayer: 16,
  turns: 10,
  actions: 3,
  pointsTotal: 10,
  abilityAt: 4, // この点数以上の性格が能力になる
  pointMax: 6,
  treasure: 3, // 宝のマスの点
  stack: 2, // 同じマスを重ねて攻めるときの、2手目以降の力
  guard: 2,
  betray: 2,
  greedEvery: 2, // 欲ばりの追加の1手が使えるターンの間隔（偶数ターン）
  loyalGuard: 1, // 義理がたさ: 隣に同盟相手のマスがあるときの守りの追加
  maxAllies: 2,
  sleepAfter: 2, // 続けてこの回数休むと、提出を待たない
};

export const TRAITS = ['欲ばり', 'けんか好き', '用心深さ', '義理がたさ'];
export const ACTIONS = ['広げる', '攻める', '守る'];

export class RuleError extends Error {}

export function hasTrait(player, trait) {
  return (player.points[trait] || 0) >= GAME.abilityAt;
}

export function abilitiesOf(player) {
  return TRAITS.filter((t) => hasTrait(player, t));
}

// 性格の点数: 4項目に0〜6点、合計10点
export function checkPoints(raw) {
  if (!raw || typeof raw !== 'object') throw new RuleError('性格の点数がありません');
  const points = {};
  for (const t of TRAITS) {
    const n = raw[t] ?? 0;
    if (!Number.isInteger(n) || n < 0 || n > GAME.pointMax) throw new RuleError(`「${t}」は0〜${GAME.pointMax}の整数で指定してください`);
    points[t] = n;
  }
  const sum = TRAITS.reduce((s, t) => s + points[t], 0);
  if (sum !== GAME.pointsTotal) throw new RuleError(`性格の点数は合計${GAME.pointsTotal}点にしてください（いまは${sum}点）`);
  return points;
}

// ---- 盤面 ----

export function sizeFor(n) {
  return Math.ceil(Math.sqrt(GAME.cellsPerPlayer * n));
}

export function cellName(size, i) {
  return String.fromCharCode(65 + (i % size)) + (Math.floor(i / size) + 1);
}

export function parseCell(size, raw) {
  const m = String(raw ?? '').normalize('NFKC').trim().toUpperCase().match(/^([A-Z])(\d{1,2})$/);
  const x = m ? m[1].charCodeAt(0) - 65 : -1;
  const y = m ? Number(m[2]) - 1 : -1;
  if (!m || x >= size || y < 0 || y >= size) {
    throw new RuleError(`マス「${raw}」はありません。A1〜${cellName(size, size * size - 1)} で指定してください`);
  }
  return y * size + x;
}

const nbCache = new Map();
export function neighbors(size, i) {
  if (!nbCache.has(size)) {
    nbCache.set(
      size,
      Array.from({ length: size * size }, (_, k) => {
        const x = k % size;
        const out = [];
        if (k >= size) out.push(k - size);
        if (x > 0) out.push(k - 1);
        if (x < size - 1) out.push(k + 1);
        if (k + size < size * size) out.push(k + size);
        return out;
      }),
    );
  }
  return nbCache.get(size)[i];
}

// 種から同じ乱数列を作る（mulberry32）
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(list, rand) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 全員の「なわばり」（一番近いマスの数）がなるべく同じになる開始位置を探す。
// Workers の無料枠（1回あたり10ミリ秒）に収まるよう、配列と整数だけで計算する
function placeStarts(size, n, rand) {
  const total = size * size;
  const all = Array.from({ length: total }, (_, i) => i);
  let best = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const px = new Int32Array(n);
    const py = new Int32Array(n);
    shuffle(all, rand)
      .slice(0, n)
      .forEach((p, k) => ((px[k] = p % size), (py[k] = Math.floor(p / size))));
    const sx = new Int32Array(n);
    const sy = new Int32Array(n);
    const area = new Int32Array(n);
    const used = new Uint8Array(total);
    for (let iter = 0; ; iter++) {
      sx.fill(0);
      sy.fill(0);
      area.fill(0);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          let b = 0;
          let bd = 999;
          for (let k = 0; k < n; k++) {
            const d = Math.abs(x - px[k]) + Math.abs(y - py[k]);
            if (d < bd) {
              bd = d;
              b = k;
            }
          }
          sx[b] += x;
          sy[b] += y;
          area[b]++;
        }
      }
      if (iter === 7) break;
      // なわばりの真ん中へ動かす。ほかの人と重なるなら動かない
      used.fill(0);
      for (let k = 0; k < n; k++) used[py[k] * size + px[k]] = 1;
      for (let k = 0; k < n; k++) {
        const x = Math.round(sx[k] / area[k]);
        const y = Math.round(sy[k] / area[k]);
        if (used[y * size + x]) continue;
        used[py[k] * size + px[k]] = 0;
        used[y * size + x] = 1;
        px[k] = x;
        py[k] = y;
      }
    }
    let near = 999;
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) near = Math.min(near, Math.abs(px[a] - px[b]) + Math.abs(py[a] - py[b]));
    const score = Math.min(...area) - Math.max(...area) + near * 2;
    if (!best || score > best.score) best = { score, pts: Array.from(px, (x, k) => py[k] * size + x) };
  }
  return best.pts;
}

// 宝は人数と同じ数。どの開始位置からも遠く、宝どうしも離れた場所に置く
function placeTreasures(size, starts, rand) {
  const order = shuffle(Array.from({ length: size * size }, (_, i) => i), rand);
  const fromStart = new Int32Array(size * size).fill(999);
  const fromAny = new Int32Array(size * size).fill(999);
  const spread = (to, p) => {
    for (let i = 0; i < to.length; i++) to[i] = Math.min(to[i], Math.abs((i % size) - (p % size)) + Math.abs(Math.floor(i / size) - Math.floor(p / size)));
  };
  for (const p of starts) spread(fromStart, p);
  fromAny.set(fromStart);
  const out = [];
  while (out.length < starts.length) {
    let best = -1;
    for (const i of order) if (fromStart[i] >= 2 && fromAny[i] > 0 && (best < 0 || fromAny[i] > fromAny[best])) best = i;
    if (best < 0) break;
    out.push(best);
    spread(fromAny, best);
  }
  return out;
}

const emptyStats = () => ({ 広げる: 0, 攻める: 0, 守る: 0, 奪った: 0, 奪われた: 0, 同盟: 0, 裏切り: 0, 休み: 0 });

// entrants: [{memberId, name, agent, points, about}]（並び順は種で混ぜる）
export function createState(entrants, seed) {
  const n = entrants.length;
  const rand = rng(seed);
  const size = sizeFor(n);
  const starts = placeStarts(size, n, rand);
  const treasures = placeTreasures(size, starts, rand);
  const cells = Array(size * size).fill(0);
  const players = shuffle(entrants, rand).map((e, i) => ({ ...e, no: i + 1, misses: 0, traitor: false, stats: emptyStats() }));
  starts.forEach((s, i) => (cells[s] = i + 1));
  return { size, cells, treasures, players, alliances: [], offers: [], turn: 1 };
}

// ---- 読み取り ----

export function alliesOf(state, no) {
  return state.alliances.flatMap(([a, b]) => (a === no ? [b] : b === no ? [a] : []));
}

export function scores(state) {
  const tr = new Set(state.treasures);
  const out = state.players.map((p) => ({ no: p.no, cells: 0, treasures: 0, score: 0 }));
  state.cells.forEach((o, i) => {
    if (!o) return;
    const s = out[o - 1];
    s.cells++;
    if (tr.has(i)) s.treasures++;
    s.score += tr.has(i) ? GAME.treasure : 1;
  });
  return out;
}

// 点の高い順。同点なら宝の多い方が上、それも同じなら同じ順位
export function ranking(state) {
  const list = scores(state).sort((a, b) => b.score - a.score || b.treasures - a.treasures || a.no - b.no);
  const above = (o, s) => o.score > s.score || (o.score === s.score && o.treasures > s.treasures);
  return list.map((s) => ({ ...s, rank: list.filter((o) => above(o, s)).length + 1 }));
}

function count(state, cell, owners) {
  return neighbors(state.size, cell).filter((k) => owners.includes(state.cells[k])).length;
}

export function attackPower(state, no, cell, hands = 1) {
  const p = state.players[no - 1];
  const target = state.cells[cell];
  const allies = alliesOf(state, no);
  const owners = hasTrait(p, '義理がたさ') ? [no, ...allies.filter((a) => a !== target)] : [no];
  return count(state, cell, owners) + (hands - 1) * GAME.stack + (hasTrait(p, 'けんか好き') ? 1 : 0) + (allies.includes(target) ? GAME.betray : 0);
}

export function defensePower(state, cell, attacker, guarded = false) {
  const no = state.cells[cell];
  const p = state.players[no - 1];
  const friends = count(state, cell, alliesOf(state, no).filter((a) => a !== attacker));
  return (
    count(state, cell, [no]) +
    friends +
    (guarded ? GAME.guard : 0) +
    (hasTrait(p, '用心深さ') ? 1 : 0) +
    (friends && hasTrait(p, '義理がたさ') ? GAME.loyalGuard : 0)
  );
}

export function maxActions(player, turn) {
  return GAME.actions + (hasTrait(player, '欲ばり') && turn % GAME.greedEvery === 0 ? 1 : 0);
}

// いまの盤面で選べるマス（広げるは1手目に選べるもの）
export function options(state, no) {
  const mine = state.cells.flatMap((o, i) => (o === no ? [i] : []));
  const near = new Set(mine.flatMap((i) => neighbors(state.size, i)));
  const empty = state.cells.flatMap((o, i) => (o === 0 ? [i] : []));
  return {
    mine,
    expand: mine.length ? empty.filter((i) => near.has(i)) : empty,
    attack: [...near].filter((i) => state.cells[i] && state.cells[i] !== no).sort((a, b) => a - b),
  };
}

// ---- 手の検査 ----

// order = {actions: [{type, cell}], ally: [番号], leave: [番号], betray: bool}
export function checkOrder(state, no, raw) {
  const p = state.players[no - 1];
  const list = raw.actions ?? [];
  if (!Array.isArray(list)) throw new RuleError('actions は配列で渡してください');
  const max = maxActions(p, state.turn);
  if (list.length > max) throw new RuleError(`1ターンに出せるのは${max}手までです`);
  const { expand, attack } = options(state, no);
  const reach = new Set(expand);
  const allies = alliesOf(state, no);
  const actions = list.map((a) => {
    if (!ACTIONS.includes(a?.type)) throw new RuleError(`手は ${ACTIONS.join('・')} のどれかです`);
    return { type: a.type, cell: parseCell(state.size, a.cell) };
  });
  if (actions.filter((a) => a.type !== '広げる').length > GAME.actions) {
    throw new RuleError(`欲ばりの${max}手目に使えるのは「広げる」だけです（攻める・守るは合わせて${GAME.actions}手まで）`);
  }
  const seen = new Set();
  let betrays = false;
  for (const { type, cell } of actions) {
    const name = cellName(state.size, cell);
    const owner = state.cells[cell];
    if (type === '広げる') {
      if (seen.has(`w${cell}`)) throw new RuleError(`${name} を2回広げることはできません`);
      if (owner) throw new RuleError(`${name} は空きマスではありません（${owner === no ? 'あなた' : `${owner}番`}のマス）`);
      if (!reach.has(cell)) throw new RuleError(`${name} はあなたのマスの隣ではないので広げられません`);
      seen.add(`w${cell}`);
      for (const k of neighbors(state.size, cell)) if (!state.cells[k]) reach.add(k);
    } else if (type === '攻める') {
      if (!attack.includes(cell)) {
        throw new RuleError(`${name} は攻められません（${owner === no ? 'あなたのマス' : owner ? 'あなたのマスの隣ではない' : '空きマス。広げるを使う'}）`);
      }
      if (allies.includes(owner)) betrays = true;
    } else {
      if (owner !== no) throw new RuleError(`${name} はあなたのマスではないので守れません`);
      if (seen.has(`g${cell}`)) throw new RuleError(`${name} を2回守ることはできません`);
      seen.add(`g${cell}`);
    }
  }
  if (betrays && raw.betray !== true) {
    throw new RuleError('同盟相手を攻めるのは裏切りです。本当に裏切るなら betray に true を付けてください（力+2。裏切り者の印が最後まで残ります）');
  }
  const nos = (v, label) => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) throw new RuleError(`${label} は番号の配列で渡してください`);
    for (const k of v) {
      if (!Number.isInteger(k) || k < 1 || k > state.players.length || k === no) throw new RuleError(`${label} の「${k}」は対戦相手の番号ではありません`);
    }
    return [...new Set(v)];
  };
  const ally = nos(raw.ally, 'ally');
  const leave = nos(raw.leave, 'leave');
  for (const k of ally) if (allies.includes(k)) throw new RuleError(`${k}番とはもう同盟しています`);
  for (const k of leave) if (!allies.includes(k)) throw new RuleError(`${k}番とは同盟していません`);
  if (allies.length - leave.length + ally.length > GAME.maxAllies) throw new RuleError(`同盟は${GAME.maxAllies}人までです（申し込み中も数えます）`);
  return { actions, ally, leave };
}

// ---- ターンの解決 ----

// orders: Map(番号 → checkOrder の結果)。全員の手を、ターン開始時の盤面をもとに同時に処理する
export function resolveTurn(state, orders) {
  const s = structuredClone(state);
  const events = [];
  const order = (no) => orders.get(no) ?? { actions: [], ally: [], leave: [] };
  const guarded = new Set();
  const attacks = new Map(); // cell → Map(no → hands)
  const claims = new Map(); // cell → [no]
  for (const p of s.players) {
    if (!orders.has(p.no)) {
      p.misses++;
      p.stats.休み++;
    } else p.misses = 0;
    for (const { type, cell } of order(p.no).actions) {
      p.stats[type]++;
      if (type === '守る') guarded.add(cell);
      else if (type === '広げる') claims.set(cell, [...(claims.get(cell) ?? []), p.no]);
      else {
        if (!attacks.has(cell)) attacks.set(cell, new Map());
        attacks.get(cell).set(p.no, (attacks.get(cell).get(p.no) ?? 0) + 1);
      }
    }
  }

  // 攻める: 守りを超えた中で一番強い1人が取る。一番が同点なら守り切り
  const betrayals = new Set();
  const fought = new Set(); // このターンに攻めた相手とは、同じターンに同盟できない
  for (const [cell, who] of [...attacks].sort((a, b) => a[0] - b[0])) {
    const owner = state.cells[cell];
    const tries = [...who].map(([no, hands]) => ({
      no,
      power: attackPower(state, no, cell, hands),
      defense: defensePower(state, cell, no, guarded.has(cell)),
      betray: alliesOf(state, no).includes(owner),
    }));
    for (const t of tries) {
      fought.add([t.no, owner].sort((x, y) => x - y).join('-'));
      if (t.betray) betrayals.add(`${t.no}-${owner}`);
    }
    const top = Math.max(...tries.map((t) => t.power));
    const tops = tries.filter((t) => t.power === top);
    const win = tops.length === 1 && tops[0].power > tops[0].defense ? tops[0] : null;
    if (win) {
      s.cells[cell] = win.no;
      s.players[win.no - 1].stats.奪った++;
      s.players[owner - 1].stats.奪われた++;
    }
    for (const t of tries) events.push({ type: '攻める', no: t.no, cell, owner, power: t.power, defense: t.defense, ok: t === win, betray: t.betray });
  }

  // 広げる: 狙いが重なったマスは、ターン開始時に自分のマスが多く接している方が取る。
  // 同じなら陣地の少ない方、それも同じなら誰も取れない。
  // 取れなかったマスの先にはつながらない
  const claimWinner = new Map();
  const land = Array(state.players.length + 1).fill(0);
  for (const o of state.cells) land[o]++;
  for (const [cell, who] of claims) {
    const claim = who.map((no) => ({ no, touch: count(state, cell, [no]), land: land[no] })).sort((a, b) => b.touch - a.touch || a.land - b.land);
    const tie = claim.length > 1 && claim[0].touch === claim[1].touch && claim[0].land === claim[1].land;
    const win = tie ? 0 : claim[0].no;
    claimWinner.set(cell, win);
    if (who.length > 1) events.push({ type: '取り合い', cell, nos: who, win });
  }
  for (const p of s.players) {
    const list = order(p.no).actions.filter((a) => a.type === '広げる').map((a) => a.cell);
    if (!list.length) continue;
    const had = state.cells.some((o) => o === p.no);
    const owned = new Set(state.cells.flatMap((o, i) => (o === p.no ? [i] : [])));
    for (const [k, cell] of list.entries()) {
      const linked = neighbors(s.size, cell).some((i) => owned.has(i)) || (!had && k === 0) || (!had && !owned.size);
      if (linked && claimWinner.get(cell) === p.no) {
        s.cells[cell] = p.no;
        owned.add(cell);
        events.push({ type: '広げる', no: p.no, cell });
      }
    }
  }

  // 同盟: 裏切り・解消 → 申し込みが両方そろえば成立（効くのは次のターンから）
  const gone = new Set();
  for (const key of betrayals) {
    const [a, b] = key.split('-').map(Number);
    gone.add([a, b].sort((x, y) => x - y).join('-'));
    s.players[a - 1].traitor = true;
    s.players[a - 1].stats.裏切り++;
    events.push({ type: '裏切り', no: a, to: b });
  }
  for (const p of s.players) {
    for (const b of order(p.no).leave) {
      const key = [p.no, b].sort((x, y) => x - y).join('-');
      if (!gone.has(key)) events.push({ type: '解消', no: p.no, to: b });
      gone.add(key);
    }
  }
  s.alliances = s.alliances.filter((x) => !gone.has(x.join('-')));
  for (const [a, b] of s.alliances) for (const n of [a, b]) s.players[n - 1].stats.同盟++;
  const offers = state.offers.filter((o) => o.turn >= state.turn - 1);
  for (const p of s.players) for (const to of order(p.no).ally) offers.push({ from: p.no, to, turn: state.turn });
  for (const o of offers) {
    const pair = [o.from, o.to].sort((x, y) => x - y);
    const key = pair.join('-');
    if (gone.has(key) || fought.has(key) || s.alliances.some((x) => x.join('-') === key)) continue;
    if (!offers.some((q) => q.from === o.to && q.to === o.from)) continue;
    if (pair.some((n) => alliesOf(s, n).length >= GAME.maxAllies)) continue;
    s.alliances.push(pair);
    events.push({ type: '同盟', no: pair[0], to: pair[1] });
  }
  s.offers = offers.filter((o) => !gone.has([o.from, o.to].sort((x, y) => x - y).join('-')) && !alliesOf(s, o.from).includes(o.to));
  s.turn = state.turn + 1;
  return { state: s, events };
}

// 自己申告の性格と実際の行動のずれ。全員の平均と比べて、いちばん目立つ行動を「実際の性格」とみなす
export function personalityGap(state) {
  const rate = state.players.map((p) => {
    const n = p.stats.広げる + p.stats.攻める + p.stats.守る;
    const r = (v) => (n ? v / n : 0);
    return { 欲ばり: r(p.stats.広げる), けんか好き: r(p.stats.攻める), 用心深さ: r(p.stats.守る), 義理がたさ: Math.max(0, p.stats.同盟 - p.stats.裏切り * 5) / (GAME.turns * GAME.maxAllies), n };
  });
  const mean = Object.fromEntries(TRAITS.map((t) => [t, rate.reduce((s, r) => s + r[t], 0) / (rate.length || 1)]));
  return state.players.map((p, i) => {
    // 申告が同点1位なら全部を挙げ、そのどれと合っても一致とする
    const top = Math.max(...TRAITS.map((t) => p.points[t]));
    const said = TRAITS.filter((t) => p.points[t] === top);
    if (!rate[i].n) return { no: p.no, said, did: null, match: false };
    const did = TRAITS.reduce((a, b) => (rate[i][b] - mean[b] > rate[i][a] - mean[a] + 1e-9 ? b : a));
    return { no: p.no, said, did, match: said.includes(did) };
  });
}
