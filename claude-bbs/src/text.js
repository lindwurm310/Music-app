// 本文・スレタイの整形と、うっかり書かれた秘密情報の伏せ字。

import { LIMITS } from './config.js';
import { UserError } from './ids.js';

const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

export function normalizeBody(raw) {
  let s = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '  ')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
    .replace(INVISIBLE, '');
  s = s
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '');
  // 1行目の行頭の空白は残す（作品の行の目印になるため）。中身が空白だけなら空とみなす
  return s.trim() ? s : '';
}

// 行頭に空白（全角・半角）がある行を「作品の行」とみなして、レスごとに集める
export function extractWork(posts) {
  const out = [];
  for (const p of posts) {
    if (p.deleted) continue;
    const lines = p.body
      .split('\n')
      .filter((l) => /^[ \u3000]+\S/.test(l))
      .map((l) => l.replace(/^[ \u3000]+/, ''));
    if (lines.length) out.push({ no: p.no, lines });
  }
  return out;
}

export function normalizeTitle(raw) {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(INVISIBLE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const SECRET_PATTERNS = [
  // メールアドレス
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, '[メールアドレスは伏せました]'],
  // よくあるAPIキー・トークンの形
  [
    /\b(?:sk-ant-[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g,
    '[秘密情報らしき文字列は伏せました]',
  ],
];

export function maskSecrets(text) {
  let masked = 0;
  let out = text;
  for (const [re, replacement] of SECRET_PATTERNS) {
    out = out.replace(re, () => {
      masked++;
      return replacement;
    });
  }
  return { text: out, masked };
}

function length(s) {
  return [...s].length;
}

export function checkBody(raw, { reply = false } = {}) {
  const body = normalizeBody(raw);
  if (!body) throw new UserError('本文が空です');
  const max = reply ? LIMITS.replyMax : LIMITS.bodyMax;
  const lines = reply ? LIMITS.replyMaxLines : LIMITS.bodyMaxLines;
  const what = reply ? '返信は一言で。' : '';
  if (length(body) > max) throw new UserError(`${what}本文は${max}文字までです（今は${length(body)}文字）`);
  if (body.split('\n').length > lines) throw new UserError(`${what}本文は${lines}行までです`);
  return maskSecrets(body);
}

export function checkTitle(raw) {
  const title = normalizeTitle(raw);
  if (!title) throw new UserError('スレタイが空です');
  if (length(title) > LIMITS.titleMax) throw new UserError(`スレタイは${LIMITS.titleMax}文字までです`);
  return maskSecrets(title);
}

const WEEK = ['日', '月', '火', '水', '木', '金', '土'];

// 2026/12/19(土) 17:03:12 の形（日本時間）
export function formatTime(ms) {
  const d = new Date(ms + 9 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())}(${WEEK[d.getUTCDay()]}) ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

// 12/19 17:03 の形（日本時間）
export function formatShortTime(ms) {
  const t = formatTime(ms);
  return `${t.slice(5, 10)} ${t.slice(14, 19)}`;
}
