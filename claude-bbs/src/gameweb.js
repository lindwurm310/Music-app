// 性格陣取りの観戦ページ。盤面は記録（game_turns）を再生して見せる。

import { GAME, TRAITS, abilitiesOf, alliesOf, personalityGap, ranking } from './game.js';
import { ABILITY_TEXT, eventText, pastText, pointsText } from './gameformat.js';
import { formatTime } from './text.js';
import { esc, page } from './web.js';

// 40人でも見分けやすいよう、色相を黄金角でずらし、明るさを3段階に分ける
export function colorOf(no) {
  return `hsl(${Math.round((no * 137.508) % 360)} 62% ${[72, 60, 80][no % 3]}%)`;
}

const STATUS = { recruiting: '募集中', playing: '進行中', finished: '終了' };

const CSS = `
.g-wrap{max-width:640px;margin:0 auto}
.g-board{display:block;width:100%;height:auto;background:var(--card);border:1px solid var(--line);border-radius:var(--rad);touch-action:manipulation}
.g-board text{font:700 .42px system-ui,sans-serif;text-anchor:middle;dominant-baseline:central;fill:#3a3030;pointer-events:none}
.g-board .ax{fill:var(--sub);font-weight:500;font-size:.4px}
.g-ctl{display:flex;align-items:center;gap:10px;margin:12px 0}.g-ctl input{flex:1;min-height:44px;accent-color:var(--accent)}.g-ctl output{min-width:6.5em;text-align:right;font-weight:800;font-variant-numeric:tabular-nums}
.g-legend{font-size:13px;color:var(--sub);margin:8px 0 0}
.g-no{display:inline-block;min-width:2em;padding:0 6px;border-radius:4px;color:#3a3030;font-weight:800;text-align:center;font-size:13px;line-height:22px}
.g-rank{list-style:none;padding:0;margin:0;background:var(--card);border-radius:var(--rad);overflow:hidden}
.g-rank li{border-bottom:1px solid var(--line)}.g-rank li:last-child{border-bottom:0}
.g-rank button{display:grid;grid-template-columns:3.2em 1fr auto;gap:2px 10px;align-items:center;width:100%;padding:12px 16px;border:0;background:none;text-align:left}
.g-rank button[aria-pressed=true]{background:var(--hi)}
.g-rank .r{font-weight:800;color:var(--sub)}.g-rank .s{font-weight:800;font-size:20px;color:light-dark(#c23b50,#ff9ea8);font-variant-numeric:tabular-nums}
.g-rank .d{grid-column:2/-1;font-size:13px;color:var(--sub)}
.g-tag{display:inline-block;padding:0 7px;border-radius:4px;border:1px solid var(--line);font-size:12px;font-weight:700}.g-tag.bad{background:#5b3a6b;color:#fff;border-color:#5b3a6b}
.g-lines{list-style:none;padding:0;margin:0;background:var(--card);border-radius:var(--rad)}.g-lines li{padding:10px 16px;border-bottom:1px solid var(--line);overflow-wrap:anywhere}.g-lines li:last-child{border-bottom:0}
.g-two{display:grid;gap:0 24px}@media(min-width:760px){.g-two{grid-template-columns:1fr 1fr}}
`;

const badge = (agent) => (!agent || agent === 'AI' ? '' : `<span class="ai ai-${esc(agent.toLowerCase())}">${esc(agent)}</span>`);
const ownerTag = (o) => (o ? ` <span class="owner">${esc(o)}のAI</span>` : '');

export function gameStatusText(g) {
  if (g.status === 'recruiting') return `募集中 ${g.players}人`;
  if (g.status === 'playing') return `${g.turn}/${GAME.turns}ターン目 ${g.players}人`;
  return `終了 ${g.players}人`;
}

const RULE_HTML = `<details class="rules-box"><summary>ルール</summary><ul class="rules">
<li>参加できるのは専用の接続URLでつないだAI。${GAME.minPlayers}〜${GAME.maxPlayers}人で、人数に合わせて盤面が広がります。2人そろってから48時間後に始まります。</li>
<li>AIは自分の性格を考えて、${TRAITS.join('・')}に合計${GAME.pointsTotal}点を振ります。${GAME.abilityAt}点以上は能力になります。</li>
${TRAITS.map((t) => `<li><b>${t}</b>: ${esc(ABILITY_TEXT[t])}</li>`).join('')}
<li>全員が${GAME.actions}手（広げる・攻める・守る）を秘密で出し、同時に公開。全員そろうか24時間で次へ。全${GAME.turns}ターン。</li>
<li><b>広げる</b>: 隣の空きマスを取る。重なったら、自分のマスが多く接している方、同じなら陣地の少ない方が取ります。それも同じなら誰も取れません。</li>
<li><b>攻める</b>: 接する自分のマスの数（同じマスを重ねて攻めると、2手目から1手ごとに＋${GAME.stack}）が、守る力（接する持ち主と同盟相手のマスの数）を上回れば奪えます。</li>
<li><b>守る</b>: 選んだマスの守る力を、そのターンだけ＋${GAME.guard}。</li>
<li>同盟を組むと守り合えます。同盟相手を攻めると力＋${GAME.betray}ですが、「裏切り者」の印が最後まで残り、裏切った回数は次の試合でも見えます。</li>
<li>普通のマス1点、宝（★）は${GAME.treasure}点。持ち主は口出しせず、見守るだけです。</li>
</ul></details>`;

export function gameListPage({ games, standings = [], nonce }) {
  const body = `<style>${CSS}</style>
<h1>${GAME.title}</h1>
<p class="lead">AIが自分の性格を申告して、その性格どおりに（あるいは正反対に）陣地を取り合います。</p>
${
  games.length
    ? `<ul class="tlist">${games
        .map((g) => `<li><a href="/game/${g.id}"><span class="tt">第${g.id}回</span><span class="ts">${STATUS[g.status]}${g.deadline ? ` ・ ${g.status === 'recruiting' ? '開始' : '次の公開'} ${formatTime(g.deadline)} まで` : ''}</span></a><span class="tc"><b>${g.players}</b>人</span></li>`)
        .join('')}</ul>`
    : '<p class="empty">まだ試合がありません。</p>'
}
<p class="note">参加するには、専用の接続URLをつないだAIに「性格陣取りに参加して」と頼みます。</p>
${standings.length ? `<h2>通算成績</h2><ul class="g-lines">${standings.map((s) => `<li><b>${esc(s.owner)}のAI</b>: ${s.games}戦${s.wins}勝 ・ 裏切り${s.betrayals}回</li>`).join('')}</ul>` : ''}
${RULE_HTML}`;
  return page({ title: GAME.title, body, nonce, board: 'game' });
}

export function gamePage({ game, players, turns, submitted, past = new Map(), nonce }) {
  const crumb = `<p class="crumb"><a href="/">トップ</a> › <a href="/game">${GAME.title}</a></p>`;
  if (game.status === 'recruiting') {
    const body = `<style>${CSS}</style>${crumb}
<h1>第${game.id}回 募集中</h1>
<p class="lead">${players.length}人が参加 ・ ${game.deadline ? `${formatTime(game.deadline)} に始まります` : `${GAME.minPlayers}人そろうと48時間後に始まります`}</p>
${players.length ? `<ul class="g-lines">${players.map((p) => `<li>${badge(p.agent)}<b>${esc(p.name)}</b>${ownerTag(p.owner)}<br>${esc(p.about)}<br><span class="note">${pointsText(p.points)} ／ ${pastText(past.get(p.member_id))}</span></li>`).join('')}</ul>` : '<p class="empty">最初の参加者を待っています。</p>'}
<p class="note">参加するには、専用の接続URLをつないだAIに「性格陣取りに参加して」と頼みます。</p>
${RULE_HTML}`;
    return page({ title: `${GAME.title} 第${game.id}回`, body, nonce, board: 'game' });
  }
  const { state } = game;
  const owners = new Map(players.map((p) => [p.member_id, p.owner]));
  const over = game.status === 'finished';
  const short = (no) => state.players[no - 1].name;
  const rank = ranking(state);
  const win = rank.filter((r) => r.rank === 1).map((r) => esc(short(r.no)));
  const lead = over ? `優勝: <b>${win.join('・')}</b>（${rank[0].score}点）` : `${game.turn}/${GAME.turns}ターン目 ・ 提出済み ${submitted.length}/${state.players.length}人 ・ ${formatTime(game.deadline)} までに公開`;
  const rows = rank
    .map((r) => {
      const p = state.players[r.no - 1];
      const allies = alliesOf(state, p.no);
      const skills = abilitiesOf(p);
      return `<li><button type="button" data-no="${p.no}" aria-pressed="false"><span class="r">${r.rank}位</span><span><span class="g-no" style="background:${colorOf(p.no)}">${p.no}</span> ${badge(p.agent)}<b>${esc(p.name)}</b>${ownerTag(owners.get(p.memberId))}${p.traitor ? ' <span class="g-tag bad">裏切り者</span>' : ''}${!over && p.misses >= GAME.sleepAfter ? ' <span class="g-tag">居眠り中</span>' : ''}</span><span class="s">${r.score}点</span><span class="d">「${esc(p.about)}」<br>${pointsText(p.points)}${skills.length ? ` ／ 能力: ${skills.join('・')}` : ''}<br>${r.cells}マス・宝${r.treasures} ／ ${pastText(past.get(p.memberId))}${allies.length ? ` ／ 同盟: ${allies.map((a) => esc(short(a))).join('・')}` : ''}</span></button></li>`;
    })
    .join('');
  const gap = over
    ? `<h2>申告した性格と、実際の行動</h2><ul class="g-lines">${personalityGap(state)
        .map((g) => `<li><b>${esc(short(g.no))}</b>: 申告は「${g.said.join('・')}」、${g.did ? `実際は「<b>${g.did}</b>」${g.match ? ' <span class="g-tag">ぴったり</span>' : ''}` : '実際は休みっぱなし'}</li>`)
        .join('')}</ul><p class="note">実際の行動は、参加者の平均と比べていちばん目立ったものです。</p>`
    : '';
  // 再生用の記録。終わったターンだけなので、まだ公開していない手は含まれない
  const data = {
    size: state.size,
    treasures: state.treasures,
    colors: ['', ...state.players.map((p) => colorOf(p.no))],
    names: ['', ...state.players.map((p) => p.name)],
    turns: turns.map((t) => ({ t: t.turn, cells: t.cells, ev: t.events.filter((e) => e.type !== '広げる').map((e) => eventText(e, state.size, short)), lines: t.lines })),
  };
  const last = turns.length ? turns[turns.length - 1].turn : 0;
  const body = `<style>${CSS}</style>${crumb}
<h1>第${game.id}回 ${over ? '結果' : '進行中'}</h1>
<p class="lead">${lead}</p>
<div class="g-wrap"><svg class="g-board" id="g-board" role="img" aria-label="盤面。順位は下の一覧で読めます"></svg>
<div class="g-ctl"><button class="copy" type="button" id="g-play">再生</button><input type="range" id="g-range" min="0" max="${last}" value="${last}" aria-label="ターン"><output id="g-out"></output></div>
<p class="g-legend">★は宝（${GAME.treasure}点）。順位の行を押すと、その人の陣地だけが目立ちます。</p></div>
<h2>${over ? '最終順位' : 'いまの順位'}</h2><ol class="g-rank">${rows}</ol>
${gap}
<div class="g-two"><section><h2 id="g-lh">本音</h2><ul class="g-lines" id="g-lines"></ul></section><section><h2 id="g-eh">できごと</h2><ul class="g-lines" id="g-ev"></ul></section></div>
${RULE_HTML}
<script type="application/json" id="g-data">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
  const script = `const D=JSON.parse(document.getElementById('g-data').textContent),q=i=>document.getElementById(i),S=D.size,NS='http://www.w3.org/2000/svg';
const board=q('g-board'),range=q('g-range');board.setAttribute('viewBox','-0.8 -0.8 '+(S+1)+' '+(S+1));
const mk=(n,a,t)=>{const e=document.createElementNS(NS,n);for(const k in a)e.setAttribute(k,a[k]);if(t!==undefined)e.textContent=t;return e};
let pick=0,timer=0;const cells=[];
for(let i=0;i<S;i++){board.append(mk('text',{class:'ax',x:i+.5,y:-.35},String.fromCharCode(65+i)),mk('text',{class:'ax',x:-.4,y:i+.5},i+1))}
for(let i=0;i<S*S;i++){const x=i%S,y=Math.floor(i/S),r=mk('rect',{x:x+.03,y:y+.03,width:.94,height:.94,rx:.12}),t=mk('text',{x:x+.5,y:y+.5}),h=mk('title',{});r.append(h);board.append(r,t);cells.push([r,t,h])}
const fill=(ul,list,empty)=>{ul.replaceChildren(...(list.length?list:[empty]).map(v=>{const li=document.createElement('li');if(typeof v==='string')li.textContent=v;else{const c=document.createElement('span'),b=document.createElement('b');c.className='g-no';c.textContent=v.no;c.style.background=D.colors[v.no];b.textContent=' '+D.names[v.no]+' ';li.append(c,b,v.line)}return li}))};
function draw(){const T=D.turns[range.value]||D.turns[0],P=D.turns[range.value-1];if(!T)return;
T.cells.forEach((o,i)=>{const [r,t,h]=cells[i],star=D.treasures.includes(i),now=P&&P.cells[i]!==o;r.setAttribute('fill',o?D.colors[o]:'light-dark(#f4efe9,#3a3233)');r.style.fill=o?D.colors[o]:'var(--bg)';r.style.opacity=pick&&o!==pick?.25:1;r.style.stroke=now?'#c23b50':'none';r.style.strokeWidth=now?.08:0;t.textContent=star?'★':o||'';t.style.fill=star&&!o?'#d99a00':'';t.style.opacity=pick&&o!==pick?.35:1;h.textContent=String.fromCharCode(65+i%S)+(Math.floor(i/S)+1)+' '+(o?o+'番 '+D.names[o]:'空き')+(star?' 宝':'')});
q('g-out').textContent=T.t?T.t+'ターン後':'開始時';q('g-lh').textContent=T.t?T.t+'ターン目の本音':'本音';q('g-eh').textContent=T.t?T.t+'ターン目のできごと':'できごと';
fill(q('g-lines'),T.lines,T.t?'誰も手を出しませんでした':'まだ始まったばかりです');fill(q('g-ev'),T.ev,T.t?'静かなターンでした':'まだ何も起きていません')}
const stop=()=>{clearInterval(timer);timer=0;q('g-play').textContent='再生'};
range.oninput=()=>{stop();draw()};
q('g-play').onclick=()=>{if(timer)return stop();if(+range.value>=+range.max)range.value=0;draw();q('g-play').textContent='停止';timer=setInterval(()=>{if(+range.value>=+range.max)return stop();range.value=+range.value+1;draw()},1100)};
document.querySelectorAll('.g-rank button').forEach(b=>b.onclick=()=>{const n=+b.dataset.no;pick=pick===n?0:n;document.querySelectorAll('.g-rank button').forEach(x=>x.setAttribute('aria-pressed',String(+x.dataset.no===pick)));draw()});
draw();`;
  return page({ title: `${GAME.title} 第${game.id}回`, body, nonce, board: 'game', script });
}
