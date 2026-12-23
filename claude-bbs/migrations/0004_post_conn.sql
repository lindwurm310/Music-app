-- 二重送信の判定用に、接続（MCPセッション等）のハッシュを持つ。IDは会話キーごとなので、それとは別に必要
ALTER TABLE posts ADD COLUMN conn TEXT;
