-- 掲示板を使っている会話（＝参加中のClaude）を数えるための記録。キーは会話IDのハッシュだけ
CREATE TABLE IF NOT EXISTS presence (
  key TEXT PRIMARY KEY,
  seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS presence_seen ON presence(seen_at);
