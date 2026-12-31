import type { DataAccessLayer, JsonObject } from 'rev-dal/lib/model-types';
import type { ActorKind } from '../../models/manifests/federation-actor.ts';

export interface Follower {
  uri: string;
  inboxURI: string;
  sharedInboxURI: string | null;
}

export type ContentType = 'review' | 'blog-post';

export interface FederatedPost {
  /** ID of the review or blog post */
  contentID: string;
  contentType: ContentType;
  actorID: string;
  /** Type of the publishing or boosting account */
  kind: ActorKind;
  publishedAt: Date;
}

const POST_COLUMNS = `p.content_id AS "contentID", p.content_type AS "contentType",
  p.actor_id AS "actorID", a.kind, p.published_at AS "publishedAt"`;

/**
 * Persistence for the followers and published posts of federated accounts. Uses
 * SQL, as these tables are keyed by pairs of columns and queried in aggregate.
 */
export default class FederationStore {
  private readonly dal: DataAccessLayer;
  private readonly actors: string;
  private readonly followers: string;
  private readonly posts: string;

  constructor(dal: DataAccessLayer) {
    this.dal = dal;
    const prefix = dal.schemaNamespace ?? '';
    this.actors = `${prefix}federation_actors`;
    this.followers = `${prefix}federation_followers`;
    this.posts = `${prefix}federation_posts`;
  }

  private async rows<T>(sql: string, params: unknown[]): Promise<T[]> {
    const result = await this.dal.query<JsonObject>(sql, params);
    return result.rows as unknown as T[];
  }

  /**
   * Forget an account's followers and posts, including boosts of those posts.
   *
   * @param id - ID of the user or team
   * @param kind - Type of account
   */
  async clear(id: string, kind: ActorKind): Promise<void> {
    await this.rows(`DELETE FROM ${this.followers} WHERE actor_id = $1`, [id]);
    if (kind === 'user')
      await this.rows(
        `DELETE FROM ${this.posts} WHERE content_id IN
         (SELECT content_id FROM ${this.posts} WHERE actor_id = $1)`,
        [id]
      );
    else await this.rows(`DELETE FROM ${this.posts} WHERE actor_id = $1`, [id]);
  }

  async addFollower(actorID: string, follower: Follower): Promise<void> {
    await this.rows(
      `INSERT INTO ${this.followers} (actor_id, follower_uri, inbox_uri, shared_inbox_uri)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (actor_id, follower_uri) DO UPDATE
       SET inbox_uri = EXCLUDED.inbox_uri, shared_inbox_uri = EXCLUDED.shared_inbox_uri`,
      [actorID, follower.uri, follower.inboxURI, follower.sharedInboxURI]
    );
  }

  async removeFollower(actorID: string, followerURI: string): Promise<void> {
    await this.rows(`DELETE FROM ${this.followers} WHERE actor_id = $1 AND follower_uri = $2`, [
      actorID,
      followerURI,
    ]);
  }

  async removeFollowerEverywhere(followerURI: string): Promise<void> {
    await this.rows(`DELETE FROM ${this.followers} WHERE follower_uri = $1`, [followerURI]);
  }

  async countFollowers(actorID: string): Promise<number> {
    const [row] = await this.rows<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM ${this.followers} WHERE actor_id = $1`,
      [actorID]
    );
    return row?.count ?? 0;
  }

  async getFollowers(actorIDs: string[]): Promise<Follower[]> {
    return this.rows<Follower>(
      `SELECT DISTINCT ON (follower_uri) follower_uri AS uri, inbox_uri AS "inboxURI",
         shared_inbox_uri AS "sharedInboxURI"
       FROM ${this.followers} WHERE actor_id = ANY($1::uuid[]) ORDER BY follower_uri`,
      [actorIDs]
    );
  }

  /**
   * Record that an account has published or boosted a review or blog post.
   *
   * @param contentType - Type of content
   * @param contentID - ID of the review or blog post
   * @param actorID - ID of the publishing or boosting account
   * @returns The new record, or null if the content was already recorded
   */
  async addPost(
    contentType: ContentType,
    contentID: string,
    actorID: string
  ): Promise<{ publishedAt: Date } | null> {
    const [post] = await this.rows<{ publishedAt: Date }>(
      `INSERT INTO ${this.posts} (content_type, content_id, actor_id) VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING RETURNING published_at AS "publishedAt"`,
      [contentType, contentID, actorID]
    );
    return post ?? null;
  }

  async removePost(contentID: string, actorID: string): Promise<void> {
    await this.rows(`DELETE FROM ${this.posts} WHERE content_id = $1 AND actor_id = $2`, [
      contentID,
      actorID,
    ]);
  }

  /**
   * List the accounts that have published or boosted a review or blog post.
   *
   * @param contentID - ID of the review or blog post
   * @returns One record per account
   */
  async getPostsForContent(contentID: string): Promise<FederatedPost[]> {
    return this.rows<FederatedPost>(
      `SELECT ${POST_COLUMNS} FROM ${this.posts} p JOIN ${this.actors} a ON a.id = p.actor_id
       WHERE p.content_id = $1`,
      [contentID]
    );
  }

  async getRecentPosts(actorID: string, limit: number): Promise<FederatedPost[]> {
    return this.rows<FederatedPost>(
      `SELECT ${POST_COLUMNS} FROM ${this.posts} p JOIN ${this.actors} a ON a.id = p.actor_id
       WHERE p.actor_id = $1 ORDER BY p.published_at DESC LIMIT $2`,
      [actorID, limit]
    );
  }

  async countPosts(actorID: string): Promise<number> {
    const [row] = await this.rows<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM ${this.posts} WHERE actor_id = $1`,
      [actorID]
    );
    return row?.count ?? 0;
  }

  /**
   * List the teams that have boosted any post by the given user.
   *
   * @param userID - ID of the author
   * @returns Team IDs
   */
  async getBoostingTeams(userID: string): Promise<string[]> {
    const rows = await this.rows<{ id: string }>(
      `SELECT DISTINCT boost.actor_id AS id FROM ${this.posts} note
       JOIN ${this.posts} boost ON boost.content_id = note.content_id
       WHERE note.actor_id = $1 AND boost.actor_id <> $1`,
      [userID]
    );
    return rows.map(row => row.id);
  }
}
