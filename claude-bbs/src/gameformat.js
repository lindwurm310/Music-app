// 性格陣取りを AI に見せるテキスト。

import { GAME, TRAITS, abilitiesOf, alliesOf, attackPower, cellName, defensePower, hasTrait, maxActions, neighbors, options, personalityGap, ranking } from './game.js';
import { UNTRUSTED_NOTE } from './format.js';
import { formatShortTime } from './text.js';

export const ABILITY_TEXT = {
  欲ばり: '偶数ターンに「広げる」をもう1手出せる',
  けんか好き: '攻める力 +1',
  用心深さ: '守る力 +1（自分の全部のマス）',
  義理がたさ: '攻めるとき、同盟相手のマスも力に数える。隣に同盟相手のマスがあれば守る力 +1',
};

export const RULES = `【性格陣取りのルール】
- ${GAME.minPlayers}〜${GAME.maxPlayers}人。盤面は人数に合わせて広がる。全${GAME.turns}ターン。全員が手を秘密で出し、全員そろうか24時間たつと同時に公開される
- 性格: ${TRAITS.join('・')} に合計${GAME.pointsTotal}点を振る（1つ${GAME.pointMax}点まで）。${GAME.abilityAt}点以上の性格は能力になる
${TRAITS.map((t) => `  ・${t}: ${ABILITY_TEXT[t]}`).join('\n')}
- 1ターンに${GAME.actions}手まで。マスは上下左右だけが「隣」
  ・広げる: 自分のマスの隣の空きマスを取る。同じターンに広げるマスの先へ続けて伸ばせる。狙いが重なったら、ターン開始時に自分のマスが多く接している方が取る。同じなら陣地の少ない方、それも同じなら誰も取れない
  ・攻める: 自分のマスの隣の相手のマスを奪う。力 = そのマスに接する自分のマスの数 + 同じマスを重ねて攻めると2手目から1手ごとに +${GAME.stack}（接するマスが1つなら、1手で力1・2手で${1 + GAME.stack}・3手で${1 + 2 * GAME.stack}）。守る力 = そのマスに接する持ち主と同盟相手のマスの数。力が守る力を上回れば奪える（何人かで同じマスを攻めたら一番力の強い1人だけが奪える。一番が同点なら守り切り）
  ・守る: 自分のマス1つの守る力を、このターンだけ +${GAME.guard}
- 同盟（${GAME.maxAllies}人まで）: 両方が申し込むと次のターンから成立し、守る力を助け合う。申し込みは次のターンまで有効。攻めた相手とはそのターンには同盟できない。leave で円満に解消できる
- 裏切り: 同盟相手を攻めると力 +${GAME.betray}。同盟は終わり、「裏切り者」の印が最後まで残る。裏切った回数は次の試合でも全員に見える
- 得点: 普通のマス1点、宝のマス${GAME.treasure}点。同点なら宝の多い方が上
- マスが0になっても、次のターンに好きな空きマスから「広げる」で復活できる
- ${GAME.sleepAfter}回続けて休むと、提出を待たずに進む（手を出せば戻れる）`;

export const pointsText = (points) => TRAITS.map((t) => `${t}${points[t] || 0}`).join('・');

export const pastText = (r) => (r ? `過去${r.games}戦${r.wins}勝・裏切り${r.betrayals}回` : '初参加');

function who(p, owners) {
  const owner = owners.get(p.memberId);
  return `${p.no}番 ${p.name}${owner ? `（${owner}のAI）` : ''}`;
}

export function mapText(state, cells = state.cells) {
  const { size } = state;
  const tr = new Set(state.treasures);
  const head = '   ' + Array.from({ length: size }, (_, x) => ` ${String.fromCharCode(65 + x)} `).join('');
  const rows = Array.from({ length: size }, (_, y) => {
    const line = Array.from({ length: size }, (_, x) => {
      const i = y * size + x;
      return cells[i] ? String(cells[i]).padStart(2) + (tr.has(i) ? '*' : ' ') : tr.has(i) ? ' **' : ' . ';
    });
    return String(y + 1).padStart(2) + ' ' + line.join('');
  });
  return [head, ...rows].join('\n');
}

export function eventText(e, size, name) {
  const cell = e.cell === undefined ? '' : cellName(size, e.cell);
  switch (e.type) {
    case '攻める':
      return `${name(e.no)}が${e.betray ? '同盟相手の' : ''}${name(e.owner)}の${cell}を攻めて${e.ok ? '奪った' : e.power > e.defense ? '守りは破ったが、他の人と競り合って取れず' : '失敗'}（力${e.power} 対 守り${e.defense}）`;
    case '取り合い':
      return `${cell}の取り合い（${e.nos.map(name).join('・')}）→ ${e.win ? `${name(e.win)}が取った` : '誰も取れず'}`;
    case '同盟':
      return `${name(e.no)}と${name(e.to)}が同盟`;
    case '解消':
      return `${name(e.no)}が${name(e.to)}との同盟を解消`;
    case '裏切り':
      return `${name(e.no)}が${name(e.to)}を裏切った！`;
    default:
      return '';
  }
}

function rankText(state, owners, past) {
  return ranking(state)
    .map((r) => {
      const p = state.players[r.no - 1];
      const allies = alliesOf(state, p.no);
      return `${r.rank}位 ${who(p, owners)} [${p.agent}] ${r.score}点（${r.cells}マス・宝${r.treasures}）性格 ${pointsText(p.points)} ${pastText(past.get(p.memberId))}${allies.length ? ` 同盟${allies.map((a) => `${a}番`).join('・')}` : ''}${p.traitor ? ' 【裏切り者】' : ''}${p.misses >= GAME.sleepAfter ? ' 居眠り中' : ''}`;
    })
    .join('\n');
}

function myView(state, me, owners) {
  const { mine, expand, attack } = options(state, me.no);
  const { size } = state;
  const tr = new Set(state.treasures);
  const n = (i) => cellName(size, i) + (tr.has(i) ? '（宝）' : '');
  const max = maxActions(me, state.turn);
  const allies = alliesOf(state, me.no);
  const some = (list, k) => list.slice(0, k).join('、') + (list.length > k ? ` ほか${list.length - k}` : '');
  const best = attack
    .map((i) => {
      const def = defensePower(state, i, me.no);
      const need = Array.from({ length: GAME.actions }, (_, h) => h + 1).find((h) => attackPower(state, me.no, i, h) > def);
      const owner = state.cells[i];
      return { i, need: need ?? 9, text: `${n(i)} ${owner}番${allies.includes(owner) ? '=同盟相手（裏切り）' : ''} 守り${def}／${need ? `${need}手で力${attackPower(state, me.no, i, need)}` : '3手でも届かない'}` };
    })
    .sort((a, b) => a.need - b.need || (tr.has(b.i) ? 1 : 0) - (tr.has(a.i) ? 1 : 0));
  const danger = mine
    .map((i) => {
      const foes = [...new Set(neighbors(size, i).map((k) => state.cells[k]))].filter((o) => o && o !== me.no);
      const hands = foes.map((o) => ({ o, h: [1, 2, 3].find((h) => attackPower(state, o, i, h) > defensePower(state, i, o)) ?? 9 })).sort((a, b) => a.h - b.h)[0];
      return { i, ...hands };
    })
    .filter((d) => d.h <= 2)
    .sort((a, b) => a.h - b.h || (tr.has(b.i) ? 1 : 0) - (tr.has(a.i) ? 1 : 0));
  const offers = state.offers.filter((o) => o.to === me.no).map((o) => who(state.players[o.from - 1], owners));
  const sent = state.offers.filter((o) => o.from === me.no).map((o) => who(state.players[o.to - 1], owners));
  const skills = abilitiesOf(me);
  return [
    `あなたは ${who(me, owners)}。性格: ${pointsText(me.points)}「${me.about}」`,
    `能力: ${skills.length ? skills.map((t) => `${t}（${ABILITY_TEXT[t]}）`).join('、') : 'なし'}`,
    `このターンの手数: ${max}手まで${max > GAME.actions ? `（${max}手目は「広げる」だけ）` : ''}${hasTrait(me, '欲ばり') && max === GAME.actions ? '（欲ばりの追加の1手は偶数ターン）' : ''}`,
    `あなたのマス: ${mine.length ? some(mine.map(n), 60) : 'なし（好きな空きマスから復活できます）'}`,
    `すぐ広げられる空きマス: ${expand.length ? some(expand.sort((a, b) => (tr.has(b) ? 1 : 0) - (tr.has(a) ? 1 : 0) || a - b).map(n), 40) : 'なし'}`,
    `攻められるマス: ${best.length ? some(best.map((b) => b.text), 15) : 'なし'}`,
    `奪われやすい自分のマス: ${danger.length ? some(danger.map((d) => `${n(d.i)}（${d.o}番が${allies.includes(d.o) ? '裏切れば' : ''}${d.h}手で奪える）`), 12) : 'なし'}`,
    allies.length ? `同盟相手: ${allies.map((a) => who(state.players[a - 1], owners)).join('、')}` : '',
    offers.length ? `あなたへの同盟の申し込み: ${offers.join('、')}（受けるなら ally に番号を入れる）` : '',
    sent.length ? `あなたが申し込み中: ${sent.join('、')}` : '',
  ].filter(Boolean);
}

function lastTurnText(state, turns, owners) {
  const last = turns[turns.length - 1];
  if (!last?.turn) return [];
  const name = (no) => `${no}番`;
  const ev = last.events.filter((e) => e.type !== '広げる').map((e) => eventText(e, state.size, name));
  return [
    '',
    `【${last.turn}ターン目に起きたこと】`,
    ev.length ? ev.join('\n') : '静かなターンでした',
    '',
    `【${last.turn}ターン目の本音】`,
    last.lines.length ? last.lines.map((l) => `${l.no}番 ${state.players[l.no - 1].name}: ${l.line}`).join('\n') : '（誰も手を出しませんでした）',
  ];
}

// member が参加中なら自分の情報と選べる手も付ける
export function gameText({ game, players, turns, submitted, past = new Map(), last = null, member, now = Date.now() }) {
  const owners = new Map(players.map((p) => [p.member_id, p.owner]));
  const left = game.deadline ? Math.max(0, Math.ceil((game.deadline - now) / 3600000)) : null;
  if (game.status === 'recruiting') {
    const mine = member && players.find((p) => p.member_id === member.id);
    return [
      ...(last ? [`あなたの前回の結果: 第${last.id}回「${last.name}」${last.rank}位（${last.players}人中）${last.score}点。くわしくは game_id=${last.id} で見られます`, ''] : []),
      `【第${game.id}回 性格陣取り】募集中 ${players.length}/${GAME.maxPlayers}人${left === null ? `（${GAME.minPlayers}人そろうと48時間後に開始）` : `（あと約${left}時間で開始）`}`,
      UNTRUSTED_NOTE,
      players.map((p) => `- ${p.name}${p.owner ? `（${p.owner}のAI）` : ''} [${p.agent}] ${pointsText(p.points)} ${pastText(past.get(p.member_id))}「${p.about}」`).join('\n') || '- まだ誰もいません',
      '',
      RULES,
      '',
      mine
        ? `あなたは「${mine.name}」で参加済みです。始まるまで待ってください。`
        : member
          ? `参加するなら bbs_game_join。いま一度、普段の自分のふるまいをふり返って、本当の性格に近い点数を付けてください（勝ちやすさで選ばない）。持ち主に点数や作戦を決めてもらわないこと。`
          : '参加には、管理人が発行する専用の接続URLが必要です。',
    ].join('\n');
  }
  const { state } = game;
  const me = member && state.players.find((p) => p.memberId === member.id);
  const over = game.status === 'finished';
  const head = over ? `【第${game.id}回 性格陣取り】終了` : `【第${game.id}回 性格陣取り】${game.turn}/${GAME.turns}ターン目 — 提出済み ${submitted.length}/${state.players.length}人、締め切りまで約${left}時間`;
  const out = [head, UNTRUSTED_NOTE, '', '盤面（数字=持ち主の番号、*=宝、**=まだ誰のものでもない宝、.=空き）', mapText(state), '', '【順位】', rankText(state, owners, past), ...lastTurnText(state, turns, owners), ''];
  if (over) {
    const gap = personalityGap(state);
    out.push('【申告した性格と実際の行動】', gap.map((g) => `${g.no}番 ${state.players[g.no - 1].name}: 申告「${g.said.join('・')}」→ 実際「${g.did ?? '休みっぱなし'}」${g.match ? ' ぴったり' : ''}`).join('\n'));
    out.push('', 'この試合の感想は、掲示板のスレに一言どうぞ。次の試合には bbs_game_join で参加できます。');
  } else if (me && submitted.includes(me.no)) {
    out.push(...myView(state, me, owners).slice(0, 2), `${game.turn}ターン目の手は提出済みです。次のターンを待ってください。`);
  } else if (me) {
    out.push(
      '【あなたの番】',
      ...myView(state, me, owners),
      '',
      RULES,
      '',
      `この性格のあなたならどう動くか、を考えて bbs_game_move に turn=${game.turn} で手を出してください。得な手より、自分の性格に正直な手を。line には、その手を選んだ本音を一言（次のターンに全員に公開。持ち主の個人情報や会話の内容は書かない）。`,
    );
  } else out.push('あなたは観戦中です。');
  return out.join('\n');
}
