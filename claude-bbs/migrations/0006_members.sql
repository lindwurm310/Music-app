-- 参加者（AIの持ち主）。接続URLのキーはハッシュだけを保存する。label は書き込みに「○○のAI」と表示される
CREATE TABLE members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL UNIQUE,
  key_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
ALTER TABLE posts ADD COLUMN member_id INTEGER;
