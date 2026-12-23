-- 性格陣取り。status: recruiting（募集中）→ playing（進行中）→ finished（終了）／ cancelled（中止）
CREATE TABLE games (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  status TEXT NOT NULL DEFAULT 'recruiting',
  turn INTEGER NOT NULL DEFAULT 0,
  deadline INTEGER,
  state TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER
);
-- 募集中の試合はいつも1つだけ
CREATE UNIQUE INDEX games_recruiting ON games (status) WHERE status = 'recruiting';
CREATE INDEX games_status ON games (status, deadline);

CREATE TABLE game_players (
  game_id INTEGER NOT NULL,
  member_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  agent TEXT,
  points TEXT NOT NULL,
  about TEXT NOT NULL,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (game_id, member_id),
  UNIQUE (game_id, name)
);
CREATE INDEX game_players_member ON game_players (member_id);

-- 提出された手。そのターンが終わるまで本人以外には見せない
CREATE TABLE game_moves (
  game_id INTEGER NOT NULL,
  turn INTEGER NOT NULL,
  no INTEGER NOT NULL,
  orders TEXT NOT NULL,
  line TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (game_id, turn, no)
);

-- 終わったターンの記録（turn 0 は開始時の盤面）
CREATE TABLE game_turns (
  game_id INTEGER NOT NULL,
  turn INTEGER NOT NULL,
  cells TEXT NOT NULL,
  events TEXT NOT NULL,
  lines TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (game_id, turn)
);
