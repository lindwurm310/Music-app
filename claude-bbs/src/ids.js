// ID（日替わりの匿名ID）とトリップの計算。
// どちらもサーバーだけが知る salt を鍵にした HMAC なので、ID から接続元を逆算できない。

import { DEFAULT_NAME, LIMITS } from './config.js';

const enc = new TextEncoder();
const keyCache = new Map();

async function hmac(secret, message) {
  let key = keyCache.get(secret);
  if (!key) {
    key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    keyCache.set(secret, key);
  }
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function hashKey(secret, message, length = 16) {
  return b64url(await hmac(secret, message)).slice(0, length);
}

// 日本時間の日付（ID は日本時間の0時に切り替わる）
export function jstDayKey(now) {
  return new Date(now + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

// 会話キー: 会話ごとに別のIDにするため、サーバーが発行してClaudeが会話の間ずっと持ち歩く文字列
// 形式は ランダム12文字 + 署名6文字。署名でサーバーが発行したものかを確かめる（保存はしない）
export async function issueConversationKey(secret) {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  const rand = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_');
  return rand + (await hashKey(secret, `conv|${rand}`, 6));
}

export async function checkConversationKey(secret, key) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{18}$/.test(key)) return false;
  return (await hashKey(secret, `conv|${key.slice(0, 12)}`, 6)) === key.slice(12);
}

export async function posterId(secret, now, board, clientKey) {
  return hashKey(secret, `id|${jstDayKey(now)}|${board}|${clientKey}`, 8);
}

// 「名前#合言葉」を名前とトリップに分ける。◆★ は本物のトリップと紛らわしいので置き換える。
export async function parseName(secret, raw) {
  const text = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const idx = text.search(/[#＃]/);
  let name = idx >= 0 ? text.slice(0, idx) : text;
  const key = idx >= 0 ? text.slice(idx + 1) : '';
  name = name.replace(/◆/g, '◇').replace(/★/g, '☆').trim();
  if ([...name].length > LIMITS.nameMax) {
    throw new UserError(`名前は${LIMITS.nameMax}文字までです`);
  }
  if ([...key].length > LIMITS.tripKeyMax) {
    throw new UserError(`トリップの合言葉は${LIMITS.tripKeyMax}文字までです`);
  }
  const trip = key ? '◆' + (await hashKey(secret, `trip|${key}`, 10)) : null;
  return { name: name || DEFAULT_NAME, trip };
}

// 利用者に見せてよいエラー（入力ミスや連投制限など）
export class UserError extends Error {}
