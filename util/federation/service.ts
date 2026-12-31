import {
  type Context,
  createFederation,
  exportJwk,
  type Federation,
  generateCryptoKeyPair,
  importJwk,
  type KvStore,
  type MessageQueue,
} from '@fedify/fedify';
import {
  Accept,
  type Activity,
  Announce,
  Create,
  Delete,
  Endpoints,
  Follow,
  Group,
  Image,
  isActor,
  LanguageString,
  Note,
  Person,
  PUBLIC_COLLECTION,
  type Recipient,
  Tombstone,
  Undo,
  Update,
} from '@fedify/vocab';
import { decodeHTML } from 'entities';
import i18n from 'i18n';
import isUUIDModule from 'is-uuid';
import type { MultilingualString } from 'rev-dal/lib/ml-string';
import mlString from 'rev-dal/lib/ml-string';
import type { DataAccessLayer } from 'rev-dal/lib/model-types';
import { Temporal } from 'temporal-polyfill';
import BlogPost, { type BlogPostInstance } from '../../models/blog-post.ts';
import FederationActor from '../../models/federation-actor.ts';
import type {
  ActorKind,
  FederationActorInstance,
  StoredKeyPair,
} from '../../models/manifests/federation-actor.ts';
import type { ReviewInstance } from '../../models/manifests/review.ts';
import type { UserInstance } from '../../models/manifests/user.ts';
import Review from '../../models/review.ts';
import Team from '../../models/team.ts';
import User from '../../models/user.ts';
import debug from '../debug.ts';
import urlUtils from '../url-utils.ts';
import { buildBlogPostContent, buildReviewContent, type PostContent } from './post-content.ts';
import FederationStore, { type ContentType, type FederatedPost } from './store.ts';

const OUTBOX_LIMIT = 20;

const ACTOR_PATH = '/ap/actors/{identifier}';
// Fedify allows only one path per type of object, and all content is published as notes
const NOTE_PATH = '/ap/{collection}/{id}';

const COLLECTIONS: Record<ContentType, string> = { review: 'reviews', 'blog-post': 'posts' };

interface NoteSource {
  id: URL;
  /** ID of the account that publishes the note */
  actorID: string;
  content: PostContent;
  language: string;
  url: URL;
  createdOn: Date;
  revisedOn?: Date | null;
}

export interface FederationServiceOptions {
  dal: DataAccessLayer;
  /** Public URL of the site */
  siteURL: string;
  kv: KvStore;
  /** Without a queue, activities are delivered immediately and never retried */
  queue?: MessageQueue;
  /** Permit connections to local servers; only for tests */
  allowPrivateAddress?: boolean;
}

const isUUID = (value: string): boolean => isUUIDModule.v4(value);

const toInstant = (date: Date) => Temporal.Instant.fromEpochMilliseconds(date.getTime());

const generateStoredKeyPair = async (
  algorithm: 'RSASSA-PKCS1-v1_5' | 'Ed25519'
): Promise<StoredKeyPair> => {
  const { publicKey, privateKey } = await generateCryptoKeyPair(algorithm);
  return { publicKey: await exportJwk(publicKey), privateKey: await exportJwk(privateKey) };
};

const resolveText = (language: string, value: MultilingualString | null | undefined): string =>
  value ? decodeHTML(mlString.resolve(language, value)?.str ?? '') : '';

/**
 * Lets people on ActivityPub servers follow users and teams that have opted in.
 * Users publish their reviews as notes, and teams boost them. Teams publish their
 * blog posts themselves. Other than follows, incoming activities are ignored.
 */
export default class FederationService {
  readonly federation: Federation<void>;
  readonly store: FederationStore;
  private readonly siteURL: URL;

  constructor(options: FederationServiceOptions) {
    this.store = new FederationStore(options.dal);
    this.siteURL = new URL(options.siteURL);
    this.federation = createFederation<void>({
      kv: options.kv,
      queue: options.queue,
      origin: this.siteURL.origin,
      allowPrivateAddress: options.allowPrivateAddress ?? false,
      manuallyStartQueue: true,
      onOutboxError: error => debug.error('Could not deliver an activity', error),
    });
    this.registerActors();
    this.registerCollections();
    this.registerInbox();
    this.federation.setObjectDispatcher(Note, NOTE_PATH, async (ctx, { collection, id }) => {
      if (!isUUID(id)) return null;
      const original = await this.getOriginalPost(id);
      if (!original || COLLECTIONS[original.contentType] !== collection) return null;
      return this.loadNote(ctx, original);
    });
  }

  /** Process queued activities until the process exits. */
  startQueue(): void {
    this.federation
      .startQueue(undefined)
      .catch((error: unknown) => debug.error('Federation queue stopped', error));
  }

  /**
   * Format the address by which an account can be found on other servers.
   *
   * @param handle - Username without the domain
   * @returns Full address, such as `@name@example.com`
   */
  getAddress(handle: string): string {
    return `@${handle}@${this.siteURL.host}`;
  }

  /**
   * Make a user or team available to be followed.
   *
   * @param kind - Type of account
   * @param id - ID of the user or team
   * @param name - Display name of the user, or slug of the team
   */
  async enable(kind: ActorKind, id: string, name: string): Promise<void> {
    if (await FederationActor.reenable(id)) return;
    if (await FederationActor.find(id)) return;

    await FederationActor.createWithHandle(id, kind, name, {
      rsa: await generateStoredKeyPair('RSASSA-PKCS1-v1_5'),
      ed25519: await generateStoredKeyPair('Ed25519'),
    });
  }

  /**
   * Withdraw a user or team, asking other servers to delete the account and
   * everything it has posted.
   *
   * @param id - ID of the user or team
   */
  async disable(id: string): Promise<void> {
    const actor = await FederationActor.find(id);
    if (!actor?.enabled) return;

    const ctx = this.createContext();
    const uri = ctx.getActorUri(id);
    const boostingTeams = await this.store.getBoostingTeams(id);
    await this.send(
      ctx,
      id,
      [id, ...boostingTeams],
      new Delete({
        id: new URL(`#delete-${Date.now()}`, uri),
        actor: uri,
        object: uri,
        to: PUBLIC_COLLECTION,
      })
    );
    await FederationActor.disable(id);
    await this.store.clear(id, actor.kind);
  }

  /**
   * Publish a new review, if its author has opted in, and boost it from the
   * review's teams that have opted in.
   *
   * @param reviewID - ID of the review
   */
  async reviewCreated(reviewID: string): Promise<void> {
    const review = await this.loadReview(reviewID);
    if (!review) return;
    const [author] = await FederationActor.findEnabled([review.createdBy]);
    if (!author) return;
    const post = await this.store.addPost('review', reviewID, author.id);
    if (!post) return;

    const ctx = this.createContext();
    const activity = this.buildCreate(ctx, this.buildReviewNote(ctx, review), author.id);
    await this.send(ctx, author.id, [author.id], activity);
    await this.updateBoosts(ctx, review);
  }

  /**
   * Send an edited review to everyone who received the original, and account
   * for changes to its teams. Reviews that were never published are ignored.
   *
   * @param reviewID - ID of the review
   */
  async reviewEdited(reviewID: string): Promise<void> {
    const posts = await this.store.getPostsForContent(reviewID);
    const authorPost = posts.find(post => post.kind === 'user');
    if (!authorPost) return;
    const review = await this.loadReview(reviewID);
    if (!review) return;

    const ctx = this.createContext();
    const note = this.buildReviewNote(ctx, review);
    await this.sendUpdate(ctx, note, authorPost.actorID, posts);
    await this.updateBoosts(ctx, review);
  }

  /**
   * Ask everyone who received a review to delete it.
   *
   * @param reviewID - ID of the review
   */
  async reviewDeleted(reviewID: string): Promise<void> {
    const posts = await this.store.getPostsForContent(reviewID);
    const authorPost = posts.find(post => post.kind === 'user');
    if (!authorPost) return;

    await this.sendDelete(this.createContext(), authorPost, posts);
  }

  /**
   * Publish a new blog post, if its team has opted in.
   *
   * @param postID - ID of the blog post
   */
  async blogPostCreated(postID: string): Promise<void> {
    const blogPost = await this.loadBlogPost(postID);
    if (!blogPost) return;
    const [team] = await FederationActor.findEnabled([blogPost.teamID]);
    if (!team) return;
    const post = await this.store.addPost('blog-post', postID, team.id);
    if (!post) return;

    const ctx = this.createContext();
    const activity = this.buildCreate(ctx, this.buildBlogPostNote(ctx, blogPost), team.id);
    await this.send(ctx, team.id, [team.id], activity);
  }

  /**
   * Send an edited blog post to the team's followers. Posts that were never
   * published are ignored.
   *
   * @param postID - ID of the blog post
   */
  async blogPostEdited(postID: string): Promise<void> {
    const posts = await this.store.getPostsForContent(postID);
    const [teamPost] = posts;
    if (!teamPost) return;
    const blogPost = await this.loadBlogPost(postID);
    if (!blogPost) return;

    const ctx = this.createContext();
    const note = this.buildBlogPostNote(ctx, blogPost);
    await this.sendUpdate(ctx, note, teamPost.actorID, posts);
  }

  /**
   * Ask everyone who received a blog post to delete it.
   *
   * @param postID - ID of the blog post
   */
  async blogPostDeleted(postID: string): Promise<void> {
    const posts = await this.store.getPostsForContent(postID);
    const [teamPost] = posts;
    if (teamPost) await this.sendDelete(this.createContext(), teamPost, posts);
  }

  /**
   * Send changed profile information to an account's followers.
   *
   * @param id - ID of the user or team
   */
  async profileEdited(id: string): Promise<void> {
    const [actor] = await FederationActor.findEnabled([id]);
    if (!actor) return;
    const ctx = this.createContext();
    const profile = await this.buildActor(ctx, actor);
    if (!profile) return;
    const uri = ctx.getActorUri(id);
    await this.send(
      ctx,
      id,
      [id],
      new Update({
        id: new URL(`#update-${Date.now()}`, uri),
        actor: uri,
        object: profile,
        to: PUBLIC_COLLECTION,
      })
    );
  }

  private createContext(): Context<void> {
    return this.federation.createContext(this.siteURL, undefined);
  }

  private async loadReview(id: string): Promise<ReviewInstance | null> {
    try {
      return await Review.getWithData(id);
    } catch (error) {
      debug.db('Could not load review for federation:', error);
      return null;
    }
  }

  private async loadBlogPost(id: string): Promise<BlogPostInstance | null> {
    try {
      return await BlogPost.getWithCreator(id);
    } catch (error) {
      debug.db('Could not load blog post for federation:', error);
      return null;
    }
  }

  // Find the record of a note's publication, as opposed to its boosts
  private async getOriginalPost(contentID: string): Promise<FederatedPost | undefined> {
    const posts = await this.store.getPostsForContent(contentID);
    return posts.find(post => post.contentType === 'blog-post' || post.kind === 'user');
  }

  private async loadNote(ctx: Context<void>, post: FederatedPost): Promise<Note | null> {
    if (post.contentType === 'blog-post') {
      const blogPost = await this.loadBlogPost(post.contentID);
      return blogPost && this.buildBlogPostNote(ctx, blogPost);
    }
    const review = await this.loadReview(post.contentID);
    return review && this.buildReviewNote(ctx, review);
  }

  private async sendUpdate(
    ctx: Context<void>,
    note: Note,
    senderID: string,
    posts: FederatedPost[]
  ): Promise<void> {
    await this.send(
      ctx,
      senderID,
      posts.map(post => post.actorID),
      new Update({
        id: new URL(`#update-${Date.now()}`, note.id ?? undefined),
        actor: ctx.getActorUri(senderID),
        object: note,
        to: PUBLIC_COLLECTION,
        cc: ctx.getFollowersUri(senderID),
      })
    );
  }

  // Withdraw a note along with its boosts, and forget about them
  private async sendDelete(
    ctx: Context<void>,
    original: FederatedPost,
    posts: FederatedPost[]
  ): Promise<void> {
    const uri = this.getNoteURI(ctx, original.contentType, original.contentID);
    await this.send(
      ctx,
      original.actorID,
      posts.map(post => post.actorID),
      new Delete({
        id: new URL('#delete', uri),
        actor: ctx.getActorUri(original.actorID),
        object: new Tombstone({ id: uri }),
        to: PUBLIC_COLLECTION,
      })
    );
    for (const post of posts) await this.store.removePost(post.contentID, post.actorID);
  }

  // Deliver an activity to the followers of all given accounts
  private async send(
    ctx: Context<void>,
    senderID: string,
    audienceIDs: string[],
    activity: Activity
  ): Promise<void> {
    const followers = await this.store.getFollowers(audienceIDs);
    if (!followers.length) return;
    const recipients: Recipient[] = followers.map(follower => ({
      id: new URL(follower.uri),
      inboxId: new URL(follower.inboxURI),
      endpoints: follower.sharedInboxURI ? { sharedInbox: new URL(follower.sharedInboxURI) } : null,
    }));
    await ctx.sendActivity({ identifier: senderID }, recipients, activity, {
      preferSharedInbox: true,
    });
  }

  // Bring boosts of a published review in line with the teams it belongs to
  private async updateBoosts(ctx: Context<void>, review: ReviewInstance): Promise<void> {
    const posts = await this.store.getPostsForContent(review.id);
    const authorPost = posts.find(post => post.kind === 'user');
    if (!authorPost) return;
    const teamIDs = (review.teams ?? []).map(team => team.id);

    for (const team of await FederationActor.findEnabled(teamIDs)) {
      // Editing an old review should not bring it to the attention of a team's new followers
      if (authorPost.publishedAt < team.enabledAt) continue;
      const boost = await this.store.addPost('review', review.id, team.id);
      if (!boost) continue;
      const activity = this.buildAnnounce(ctx, review.id, team.id, boost.publishedAt);
      await this.send(ctx, team.id, [team.id], activity);
    }

    for (const post of posts) {
      if (post.kind !== 'team' || teamIDs.includes(post.actorID)) continue;
      const actor = ctx.getActorUri(post.actorID);
      const announce = this.buildAnnounce(ctx, review.id, post.actorID, post.publishedAt);
      await this.send(
        ctx,
        post.actorID,
        [post.actorID],
        new Undo({
          id: new URL(`#undo-${review.id}-${Date.now()}`, actor),
          actor,
          object: announce,
          to: PUBLIC_COLLECTION,
        })
      );
      await this.store.removePost(review.id, post.actorID);
    }
  }

  private getNoteURI(ctx: Context<void>, type: ContentType, id: string): URL {
    return ctx.getObjectUri(Note, { collection: COLLECTIONS[type], id });
  }

  private buildReviewNote(ctx: Context<void>, review: ReviewInstance): Note {
    const language = review.originalLanguage ?? 'en';
    const url = new URL(`/review/${review.id}`, this.siteURL);
    const subjectURL = review.thing?.urls?.[0];
    const content = buildReviewContent({
      subject:
        resolveText(language, review.thing?.label) ||
        (subjectURL ? urlUtils.prettify(subjectURL) : ''),
      title: resolveText(language, review.title),
      starRating: review.starRating,
      markdown: resolveText(language, review.text),
      language,
      url: url.href,
    });
    return this.buildNote(ctx, {
      id: this.getNoteURI(ctx, 'review', review.id),
      actorID: review.createdBy,
      content,
      language,
      url,
      createdOn: review.createdOn,
      revisedOn: review._revDate,
    });
  }

  private buildBlogPostNote(ctx: Context<void>, blogPost: BlogPostInstance): Note {
    const language = blogPost.originalLanguage ?? 'en';
    // Unlike a URL containing the team's name, this one is short and remains the same
    const url = new URL(`/team/${blogPost.teamID}/post/${blogPost.id}`, this.siteURL);
    const { creator } = blogPost;
    const content = buildBlogPostContent({
      title: resolveText(language, blogPost.title),
      byline: creator
        ? i18n.__({ phrase: 'fediverse byline', locale: language }, creator.displayName)
        : '',
      markdown: resolveText(language, blogPost.text),
      language,
      url: url.href,
    });
    return this.buildNote(ctx, {
      id: this.getNoteURI(ctx, 'blog-post', blogPost.id),
      actorID: blogPost.teamID,
      content,
      language,
      url,
      createdOn: blogPost.createdOn,
      revisedOn: blogPost._revDate,
    });
  }

  private buildNote(ctx: Context<void>, source: NoteSource): Note {
    const { id, actorID, content, language, url, createdOn, revisedOn } = source;
    return new Note({
      id,
      attribution: ctx.getActorUri(actorID),
      contents: [content.html, new LanguageString(content.html, language)],
      url,
      published: toInstant(createdOn),
      updated: revisedOn && revisedOn > createdOn ? toInstant(revisedOn) : undefined,
      to: PUBLIC_COLLECTION,
      cc: ctx.getFollowersUri(actorID),
    });
  }

  private buildCreate(ctx: Context<void>, note: Note, actorID: string): Create {
    return new Create({
      id: new URL('#create', note.id ?? undefined),
      actor: ctx.getActorUri(actorID),
      object: note,
      published: note.published,
      to: PUBLIC_COLLECTION,
      cc: ctx.getFollowersUri(actorID),
    });
  }

  private buildAnnounce(
    ctx: Context<void>,
    reviewID: string,
    teamID: string,
    publishedAt: Date
  ): Announce {
    const actor = ctx.getActorUri(teamID);
    return new Announce({
      // The time distinguishes repeated boosts, e.g., if a team is removed and added again
      id: new URL(`#boost-${reviewID}-${publishedAt.getTime()}`, actor),
      actor,
      object: this.getNoteURI(ctx, 'review', reviewID),
      published: toInstant(publishedAt),
      to: PUBLIC_COLLECTION,
      cc: ctx.getFollowersUri(teamID),
    });
  }

  private async buildActor(
    ctx: Context<void>,
    actor: FederationActorInstance
  ): Promise<Person | Group | null> {
    const keys = await ctx.getActorKeyPairs(actor.id);
    const common = {
      id: ctx.getActorUri(actor.id),
      preferredUsername: actor.handle,
      inbox: ctx.getInboxUri(actor.id),
      outbox: ctx.getOutboxUri(actor.id),
      followers: ctx.getFollowersUri(actor.id),
      endpoints: new Endpoints({ sharedInbox: ctx.getInboxUri() }),
      publicKey: keys[0]?.cryptographicKey,
      assertionMethods: keys.map(key => key.multikey),
      // Rendered from the SVG files of the same name, as Mastodon does not accept SVG avatars
      icon: new Image({
        url: new URL(`/static/img/avatar-${actor.kind}.png`, this.siteURL),
        mediaType: 'image/png',
      }),
      manuallyApprovesFollowers: false,
      discoverable: true,
    };

    const describe = (language: string, html: MultilingualString | null | undefined): string => {
      const phrase =
        actor.kind === 'team' ? 'fediverse profile notice team' : 'fediverse profile notice';
      const notice = i18n.__({ phrase, locale: language });
      return `${(html && mlString.resolve(language, html)?.str) || ''}<p>${notice}</p>`;
    };

    try {
      if (actor.kind === 'user') {
        const user = (await User.filterWhere({ id: actor.id })
          .getJoin({ meta: true })
          .first()) as UserInstance | null;
        if (!user) return null;
        const { meta } = user;
        return new Person({
          ...common,
          name: user.displayName,
          summary: describe(meta?.originalLanguage ?? 'en', meta?.bio?.html),
          url: new URL(`/user/${user.urlName}`, this.siteURL),
          published: user.registrationDate ? toInstant(user.registrationDate) : undefined,
        });
      }

      const team = await Team.getWithData(actor.id, {
        withMembers: false,
        withModerators: false,
        withJoinRequests: false,
      });
      const language = team.originalLanguage ?? 'en';
      return new Group({
        ...common,
        name: resolveText(language, team.name),
        summary: describe(language, team.description?.html),
        url: new URL(`/team/${team.urlID}`, this.siteURL),
        published: toInstant(team.createdOn),
      });
    } catch (error) {
      debug.db('Could not load federated account:', error);
      return null;
    }
  }

  private registerActors(): void {
    this.federation
      .setActorDispatcher(ACTOR_PATH, async (ctx, identifier) => {
        const actor = await this.getActorByIdentifier(identifier);
        if (!actor) return null;
        if (!actor.enabled) return new Tombstone({ id: ctx.getActorUri(identifier) });
        return this.buildActor(ctx, actor);
      })
      .mapHandle(async (_ctx, handle) => {
        const actor = await FederationActor.findByHandle(handle);
        return actor?.enabled ? actor.id : null;
      })
      .setKeyPairsDispatcher(async (_ctx, identifier) => {
        const pairs = isUUID(identifier) ? await FederationActor.getKeyPairs(identifier) : [];
        return Promise.all(
          pairs.map(async pair => ({
            publicKey: await importJwk(pair.publicKey, 'public'),
            privateKey: await importJwk(pair.privateKey, 'private'),
          }))
        );
      });
  }

  private registerCollections(): void {
    // Followers are counted, but not listed
    this.federation
      .setFollowersDispatcher(`${ACTOR_PATH}/followers`, async (_ctx, identifier) =>
        (await this.getEnabledActor(identifier)) ? { items: [] } : null
      )
      .setCounter(async (_ctx, identifier) =>
        (await this.getEnabledActor(identifier)) ? this.store.countFollowers(identifier) : null
      );

    this.federation
      .setOutboxDispatcher(`${ACTOR_PATH}/outbox`, async (ctx, identifier) => {
        if (!(await this.getEnabledActor(identifier))) return null;
        const posts = await this.store.getRecentPosts(identifier, OUTBOX_LIMIT);
        const items = await Promise.all(posts.map(post => this.buildOutboxItem(ctx, post)));
        return { items: items.filter(item => item !== null) };
      })
      .setCounter(async (_ctx, identifier) =>
        (await this.getEnabledActor(identifier)) ? this.store.countPosts(identifier) : null
      );
  }

  private async buildOutboxItem(ctx: Context<void>, post: FederatedPost): Promise<Activity | null> {
    if (post.contentType === 'review' && post.kind === 'team')
      return this.buildAnnounce(ctx, post.contentID, post.actorID, post.publishedAt);
    const note = await this.loadNote(ctx, post);
    return note && this.buildCreate(ctx, note, post.actorID);
  }

  private registerInbox(): void {
    this.federation
      .setInboxListeners(`${ACTOR_PATH}/inbox`, '/ap/inbox')
      .on(Follow, async (ctx, follow) => {
        const target = await this.getFollowedActor(ctx, follow);
        if (!target || !follow.id || !follow.actorId) return;
        const follower = await follow.getActor(ctx);
        if (!isActor(follower) || !follower.id || !follower.inboxId) return;

        await this.store.addFollower(target.id, {
          uri: follower.id.href,
          inboxURI: follower.inboxId.href,
          sharedInboxURI: follower.endpoints?.sharedInbox?.href ?? null,
        });
        const actor = ctx.getActorUri(target.id);
        await ctx.sendActivity(
          { identifier: target.id },
          follower,
          new Accept({
            id: new URL(`#accept-${Date.now()}`, actor),
            actor,
            to: follower.id,
            object: follow,
          })
        );
      })
      .on(Undo, async (ctx, undo) => {
        const follow = await undo.getObject(ctx);
        if (!(follow instanceof Follow) || !undo.actorId) return;
        if (follow.actorId?.href !== undo.actorId.href) return;
        const target = await this.getFollowedActor(ctx, follow);
        if (target) await this.store.removeFollower(target.id, undo.actorId.href);
      })
      .on(Delete, async (_ctx, deletion) => {
        if (deletion.actorId && deletion.objectId?.href === deletion.actorId.href)
          await this.store.removeFollowerEverywhere(deletion.actorId.href);
      })
      .onError((_ctx, error) => debug.error('Could not process an incoming activity', error));
  }

  private async getFollowedActor(
    ctx: Context<void>,
    follow: Follow
  ): Promise<FederationActorInstance | null> {
    const target = ctx.parseUri(follow.objectId);
    return target?.type === 'actor' ? this.getEnabledActor(target.identifier) : null;
  }

  private async getEnabledActor(identifier: string): Promise<FederationActorInstance | null> {
    const actor = await this.getActorByIdentifier(identifier);
    return actor?.enabled ? actor : null;
  }

  // Identifiers come from request URLs and may not be valid IDs
  private async getActorByIdentifier(identifier: string): Promise<FederationActorInstance | null> {
    return isUUID(identifier) ? FederationActor.find(identifier) : null;
  }
}
