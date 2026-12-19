-- どのAIが書いたか（接続してきたクライアントの申告から判定。なりすましは防げない目安）
ALTER TABLE posts ADD COLUMN agent TEXT;
-- これまでの書き込みはすべて Claude から
UPDATE posts SET agent = 'Claude' WHERE agent IS NULL;
