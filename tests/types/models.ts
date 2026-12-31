import type { VersionedModelConstructor } from 'rev-dal/lib/model-types';

/** Model types for tests, which load the models themselves only after the DAL is set up. */
export type AccountRequestModel = typeof import('../../models/account-request.ts').default;
export type BlogPostModel = typeof import('../../models/blog-post.ts').default;
export type FederationActorModel = typeof import('../../models/federation-actor.ts').default;
export type FileModel = typeof import('../../models/file.ts').default;
export type PasswordResetTokenModel = typeof import('../../models/password-reset-token.ts').default;
export type ReviewModel = typeof import('../../models/review.ts').default;
export type TeamJoinRequestModel = typeof import('../../models/team-join-request.ts').default;
export type TeamModel = typeof import('../../models/team.ts').default;
export type TeamSlugModel = typeof import('../../models/team-slug.ts').default;
export type ThingModel = typeof import('../../models/thing.ts').default;
export type ThingSlugModel = typeof import('../../models/thing-slug.ts').default;
export type UserMetaModel = typeof import('../../models/user-meta.ts').default;
export type UserModel = typeof import('../../models/user.ts').default;

/** Models by the name of their table. */
export interface ModelsByTable {
  account_requests: AccountRequestModel;
  blog_posts: BlogPostModel;
  federation_actors: FederationActorModel;
  files: FileModel;
  password_reset_tokens: PasswordResetTokenModel;
  reviews: ReviewModel;
  team_join_requests: TeamJoinRequestModel;
  teams: TeamModel;
  team_slugs: TeamSlugModel;
  things: ThingModel;
  thing_slugs: ThingSlugModel;
  user_metas: UserMetaModel;
  users: UserModel;
}

/** Versioned model as used by tests that cover several models alike. */
export type EditableModel = Pick<VersionedModelConstructor, 'get' | 'filterWhere'>;
