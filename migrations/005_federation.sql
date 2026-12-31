-- ActivityPub federation: opted-in accounts, their followers, and published posts

CREATE TABLE federation_actors (
  id UUID PRIMARY KEY, -- ID of the user or team
  kind VARCHAR(4) NOT NULL CHECK (kind IN ('user', 'team')),
  handle VARCHAR(64) NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  enabled_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  key_pairs JSONB NOT NULL
);

CREATE UNIQUE INDEX idx_federation_actors_handle ON federation_actors (lower(handle));

CREATE TABLE federation_followers (
  actor_id UUID NOT NULL REFERENCES federation_actors(id) ON DELETE CASCADE,
  follower_uri TEXT NOT NULL,
  inbox_uri TEXT NOT NULL,
  shared_inbox_uri TEXT,
  followed_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),

  PRIMARY KEY (actor_id, follower_uri)
);

CREATE TABLE federation_posts (
  review_id UUID NOT NULL,
  actor_id UUID NOT NULL REFERENCES federation_actors(id) ON DELETE CASCADE,
  published_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),

  PRIMARY KEY (review_id, actor_id)
);

CREATE INDEX idx_federation_posts_actor ON federation_posts (actor_id, published_at DESC);

COMMENT ON TABLE federation_actors IS 'Users and teams that have opted in to being followed via ActivityPub';
COMMENT ON COLUMN federation_actors.handle IS 'Fediverse username; assigned on first opt-in and kept when the user or team is renamed';
COMMENT ON COLUMN federation_actors.key_pairs IS 'Signing keys by algorithm, as {publicKey, privateKey} JWK objects; must be kept secret';
COMMENT ON TABLE federation_followers IS 'Remote accounts following a local user or team';
COMMENT ON TABLE federation_posts IS 'Reviews published by a user, or boosted by a team';
