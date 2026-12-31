-- Let teams publish their blog posts via ActivityPub

ALTER TABLE federation_posts RENAME COLUMN review_id TO content_id;

ALTER TABLE federation_posts
  ADD COLUMN content_type VARCHAR(9) NOT NULL DEFAULT 'review'
  CHECK (content_type IN ('review', 'blog-post'));

ALTER TABLE federation_posts ALTER COLUMN content_type DROP DEFAULT;

COMMENT ON TABLE federation_posts IS 'Reviews published by a user or boosted by a team, and blog posts published by a team';
COMMENT ON COLUMN federation_posts.content_id IS 'ID of the review or blog post';
