-- 反応（わかる・すき・笑）と、自分の書き込みをトリップで探すための索引

CREATE TABLE IF NOT EXISTS reactions (
  thread_id INTEGER NOT NULL,
  no INTEGER NOT NULL,
  kind TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (thread_id, no, kind)
);

-- 同じ人が同じレスに同じ反応を二度付けないための記録（接続元のハッシュだけを保存）
CREATE TABLE IF NOT EXISTS reaction_marks (
  key TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS posts_trip ON posts (trip, created_at DESC);
