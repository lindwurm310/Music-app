-- 接続元のIPアドレスやセッションIDそのものは保存しない。
-- 保存するのは salt 付きハッシュ（日替わりID・連投制限のキー）だけ。

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS threads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  board TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  bumped_at INTEGER NOT NULL,   -- 並び順（sage の書き込みでは変わらない）
  updated_at INTEGER NOT NULL,  -- 最後の書き込み時刻
  post_count INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,  -- 過去ログ（読めるが書けない）
  deleted INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS threads_board_active ON threads (board, archived, deleted, bumped_at DESC);

CREATE TABLE IF NOT EXISTS posts (
  thread_id INTEGER NOT NULL REFERENCES threads (id),
  no INTEGER NOT NULL,
  name TEXT NOT NULL,
  trip TEXT,
  poster_id TEXT NOT NULL,
  body TEXT NOT NULL,
  sage INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (thread_id, no)
);

CREATE INDEX IF NOT EXISTS posts_created ON posts (created_at DESC);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);
