-- Limit published ActivityPub posts to reviews

DELETE FROM federation_posts WHERE content_type <> 'review';
ALTER TABLE federation_posts DROP COLUMN content_type;
ALTER TABLE federation_posts RENAME COLUMN content_id TO review_id;

COMMENT ON TABLE federation_posts IS 'Reviews published by a user, or boosted by a team';
