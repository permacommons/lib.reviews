import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { integrateFederation } from '@fedify/express';
import { createFederation, generateCryptoKeyPair, MemoryKvStore } from '@fedify/fedify';
import {
  Accept,
  type Activity,
  Announce,
  Create,
  Delete,
  Endpoints,
  Follow,
  Note,
  Person,
  Undo,
  Update,
} from '@fedify/vocab';
import test from 'ava';
import type { Express } from 'express';
import express from 'express';
import type { DataAccessLayer } from 'rev-dal/lib/model-types';
import supertest from 'supertest';
import { createFederationMiddleware } from '../util/federation/middleware.ts';
import FederationService from '../util/federation/service.ts';
import { extractCSRF, registerTestUser } from './helpers/integration-helpers.ts';
import { mockSearch, unmockSearch } from './helpers/mock-search.ts';
import { required } from './helpers/required.ts';
import { setupPostgresTest } from './helpers/setup-postgres-test.ts';
import type { FederationActorModel, UserModel } from './types/models.ts';

mockSearch();

const { dalFixture, bootstrapPromise } = setupPostgresTest(test, {
  schemaNamespace: 'federation',
  cleanupTables: [
    'federation_posts',
    'federation_followers',
    'federation_actors',
    'blog_posts',
    'reviews',
    'things',
    'teams',
    'users',
  ],
});

type Agent = ReturnType<typeof supertest.agent>;

let FederationActor: FederationActorModel;
let User: UserModel;
let app: Express;
let service: FederationService;
let siteURL: string;
let remoteURL: string;
const servers: Server[] = [];

// Activities whose signatures the remote server has verified
let received: Activity[] = [];

const listen = async (handler: Express): Promise<string> => {
  const server = handler.listen(0);
  servers.push(server);
  await new Promise(resolve => server.once('listening', resolve));
  return `http://localhost:${(server.address() as AddressInfo).port}`;
};

const waitFor = async (condition: () => boolean | Promise<boolean>, what: string) => {
  const deadline = Date.now() + 10_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};

const waitForActivity = async <T extends Activity>(
  type: new (...args: never[]) => T
): Promise<T> => {
  await waitFor(() => received.some(activity => activity instanceof type), type.name);
  return received.find((activity): activity is T => activity instanceof type) as T;
};

const remote = createFederation<void>({ kv: new MemoryKvStore(), allowPrivateAddress: true });

const setupRemote = async () => {
  const keyPairs = [await generateCryptoKeyPair('RSASSA-PKCS1-v1_5')];
  remote
    .setActorDispatcher('/people/{identifier}', async (ctx, identifier) => {
      const [key] = await ctx.getActorKeyPairs(identifier);
      return new Person({
        id: ctx.getActorUri(identifier),
        preferredUsername: identifier,
        inbox: ctx.getInboxUri(identifier),
        endpoints: new Endpoints({ sharedInbox: ctx.getInboxUri() }),
        publicKey: key?.cryptographicKey,
      });
    })
    .setKeyPairsDispatcher(() => keyPairs);
  const record = (_ctx: unknown, activity: Activity) => {
    received.push(activity);
  };
  remote
    .setInboxListeners('/people/{identifier}/inbox', '/inbox')
    .on(Accept, record)
    .on(Create, record)
    .on(Update, record)
    .on(Delete, record)
    .on(Announce, record)
    .on(Undo, record);
  const remoteApp = express();
  remoteApp.use(integrateFederation(remote, () => undefined));
  remoteURL = await listen(remoteApp);
};

const remoteContext = () => remote.createContext(new URL(remoteURL), undefined);

const sendFromRemote = async (id: string, build: (actor: URL, target: URL) => Activity) => {
  const target = service.federation.createContext(new URL(siteURL), undefined).getActorUri(id);
  const ctx = remoteContext();
  const activity = build(ctx.getActorUri('alice'), target);
  await ctx.sendActivity(
    { identifier: 'alice' },
    { id: target, inboxId: new URL(`${target.href}/inbox`) },
    activity
  );
};

const buildFollow = (actor: URL, target: URL) =>
  new Follow({ id: new URL(`${remoteURL}/follows/${target.pathname}`), actor, object: target });

const follow = async (id: string) => {
  await sendFromRemote(id, buildFollow);
  await waitFor(async () => (await service.store.countFollowers(id)) === 1, 'follower');
  await waitForActivity(Accept);
  received = [];
};

const register = async (name: string) => {
  const agent = supertest.agent(app);
  await registerTestUser(agent, { username: name, password: 'password123' });
  const user = await User.findByURLName(name.replace(/ /g, '_'));
  user.isTrusted = true;
  await user.save();
  return { agent, user };
};

const submit = async (agent: Agent, formURL: string, fields: object, action = formURL) => {
  const form = await agent.get(formURL).expect(200);
  return agent
    .post(action)
    .type('form')
    .send({ _csrf: required(extractCSRF(form.text), 'CSRF token'), ...fields });
};

const setFederation = async (agent: Agent, page: string, action: 'enable' | 'disable') => {
  const response = await submit(agent, page, { 'federation-action': action }, `${page}/federation`);
  return response.status;
};

const reviewFields = (text = 'A review.') => ({
  'review-title': 'Worth it',
  'review-text': text,
  'review-rating': 4,
  'review-language': 'en',
  'review-action': 'publish',
});

const postReview = async (agent: Agent, url: string, teams: string[] = []): Promise<string> => {
  const response = await submit(agent, '/new/review', {
    ...reviewFields(),
    'review-url': url,
    teams,
  });
  const page = await agent.get(required(response.headers.location, 'redirect')).expect(200);
  return required(page.text.match(/\/review\/([0-9a-f-]{36})\/edit/)?.[1], 'review ID');
};

const blogPostFields = (text: string) => ({
  'post-title': 'Club news',
  'post-text': text,
  'post-language': 'en',
  'post-action': 'publish',
});

const createBlogPost = async (agent: Agent, teamPage: string, text: string): Promise<string> => {
  const response = await submit(agent, `${teamPage}/new/post`, blogPostFields(text));
  return required(response.headers.location?.match(/\/post\/([0-9a-f-]{36})$/)?.[1], 'post ID');
};

const createTeam = async (agent: Agent, name: string) => {
  const response = await submit(agent, '/new/team', {
    'team-name': name,
    'team-motto': 'Motto',
    'team-description': 'Description',
    'team-language': 'en',
    'team-action': 'publish',
  });
  const page = required(response.headers.location, 'redirect');
  const rows = await dalFixture.query(
    `SELECT id FROM ${dalFixture.schemaNamespace}teams WHERE _old_rev_of IS NULL`
  );
  return { page, id: String(required(rows.rows[0], 'team').id) };
};

test.before(async () => {
  await bootstrapPromise;
  const models = await dalFixture.initializeModels([
    { key: 'federation_actors', alias: 'FederationActor' },
    { key: 'users', alias: 'User' },
  ]);
  FederationActor = models.FederationActor;
  User = models.User;

  const { default: getApp, resetAppForTesting } = await import('../app.ts');
  await resetAppForTesting();
  const site = await getApp();

  app = express();
  siteURL = await listen(app);
  service = new FederationService({
    dal: site.locals.dal as DataAccessLayer,
    siteURL,
    kv: new MemoryKvStore(),
    allowPrivateAddress: true,
  });
  site.locals.federation = service;
  app.use(createFederationMiddleware(service, siteURL));
  app.use(site);

  await setupRemote();
});

test.beforeEach(() => {
  received = [];
});

test.after.always(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  unmockSearch();
});

test.serial('Users cannot be found unless they opt in', async t => {
  const { agent, user } = await register('Jane Doe');
  const { host } = new URL(siteURL);
  const webfinger = `/.well-known/webfinger?resource=acct:jane_doe@${host}`;
  const actorPath = `/ap/actors/${user.id}`;
  const getActor = () => supertest(app).get(actorPath).set('Accept', 'application/activity+json');

  await supertest(app).get(webfinger).expect(404);
  await getActor().expect(404);

  t.is(await setFederation(agent, '/user/Jane_Doe', 'enable'), 302);
  const found = await supertest(app).get(webfinger).expect(200);
  t.is(JSON.parse(found.text).links[0].href, siteURL + actorPath);
  const actor = JSON.parse((await getActor().expect(200)).text);
  t.is(actor.type, 'Person');
  t.is(actor.preferredUsername, 'Jane_Doe');
  t.is(actor.name, 'Jane Doe');
  t.is(actor.icon.url, `${siteURL}/static/img/avatar-user.png`);
  await supertest(app)
    .get(new URL(actor.icon.url).pathname)
    .expect(200)
    .expect('Content-Type', 'image/png');
  t.false(JSON.stringify(actor).includes('"d":'));

  const page = await supertest(app).get('/user/Jane_Doe').expect(200);
  t.true(page.text.includes(`@Jane_Doe@${host}`));
  t.false(page.text.includes('federation-form'));
  await supertest(app)
    .get(actorPath)
    .set('Accept', 'text/html')
    .expect(302)
    .expect('Location', '/user/Jane_Doe');

  await setFederation(agent, '/user/Jane_Doe', 'disable');
  await getActor().expect(410);
  await supertest(app).get(webfinger).expect(404);
});

test.serial('Only the user or team moderators can opt in', async t => {
  const { agent, user } = await register('Owner');
  const { agent: other } = await register('Other');
  const team = await createTeam(agent, 'Book Club');

  t.false((await other.get('/user/Owner')).text.includes('federation-form'));
  for (const page of ['/user/Owner', team.page]) {
    const response = await submit(
      other,
      '/user/Other',
      { 'federation-action': 'enable' },
      `${page}/federation`
    );
    t.is(response.status, 403);
  }
  t.is(await FederationActor.find(user.id), null);
  t.is(await FederationActor.find(team.id), null);

  t.is(await setFederation(agent, team.page, 'enable'), 302);
  t.is((await FederationActor.find(team.id))?.handle, 'team-book-club');
  const profile = await supertest(app)
    .get(`/ap/actors/${team.id}`)
    .set('Accept', 'application/activity+json')
    .expect(200);
  const { icon } = JSON.parse(profile.text);
  await supertest(app).get(new URL(icon.url).pathname).expect(200);
  t.true(icon.url.endsWith('/avatar-team.png'));
});

test.serial('Handles are unique and kept, and signing keys are not loaded by default', async t => {
  const users = [];
  for (const name of ['Zoe', 'Zoë', 'ZOÉ']) users.push((await register(name)).user);
  await Promise.all(
    // Repeated requests may arrive at the same time
    [...users, ...users].map(user => service.enable('user', user.id, user.displayName))
  );
  const actors = await FederationActor.findEnabled(users.map(user => user.id));
  t.deepEqual(actors.map(actor => actor.handle.toLowerCase()).sort(), ['zoe', 'zoe-2', 'zoe-3']);
  t.is(await FederationActor.findByHandle('zo_'), null);

  const [actor] = actors;
  if (!actor) return t.fail();
  t.falsy(actor.keyPairs);
  t.false(JSON.stringify(actor).includes('privateKey'));
  const keys = await FederationActor.getKeyPairs(actor.id);
  t.deepEqual(
    keys.map(({ privateKey }) => privateKey.kty),
    ['RSA', 'OKP']
  );

  await service.disable(actor.id);
  t.deepEqual(await FederationActor.findEnabled([actor.id]), []);
  await service.enable('user', actor.id, 'Renamed');
  t.is((await FederationActor.find(actor.id))?.handle, actor.handle);
  t.deepEqual(await FederationActor.getKeyPairs(actor.id), keys);
});

test.serial('Followers receive new, edited and deleted reviews', async t => {
  const { agent, user } = await register('Reviewer');
  const oldReviewID = await postReview(agent, 'https://example.com/before');
  await setFederation(agent, '/user/Reviewer', 'enable');
  await follow(user.id);

  await submit(agent, `/review/${oldReviewID}/edit`, reviewFields('Changed.'));

  const id = await postReview(agent, 'https://example.com/after');
  const note = (await (await waitForActivity(Create)).getObject()) as Note;
  t.is(received.length, 1, 'the review from before opting in is not sent');
  t.is(note.updated, null, 'new content is not marked as edited');
  t.is(note.url?.toString(), `${siteURL}/review/${id}`);
  t.true(String(note.content).includes('★★★★☆ (4/5)'));
  t.true(String(note.content).includes('<p>A review.</p>'));

  const fetched = await supertest(app)
    .get(required(note.id).pathname)
    .set('Accept', 'application/activity+json')
    .expect(200);
  t.is(JSON.parse(fetched.text).type, 'Note');
  await supertest(app)
    .get(`/ap/reviews/${oldReviewID}`)
    .set('Accept', 'application/activity+json')
    .expect(404);

  await submit(agent, `/review/${id}/edit`, reviewFields('Rather &lt; good & "fine".'));
  const edited = (await (await waitForActivity(Update)).getObject()) as Note;
  t.is(edited.id?.href, note.id?.href);
  t.true(String(edited.content).includes('Rather &lt; good &amp; “fine”.'));
  t.truthy(edited.updated);

  await submit(agent, `/review/${id}/delete`, { 'delete-action': 'delete' });
  t.is((await waitForActivity(Delete)).objectId?.href, note.id?.href);
  await waitFor(async () => (await service.store.countPosts(user.id)) === 0, 'post removal');
});

test.serial('Teams boost reviews by members who have opted in', async t => {
  const { agent, user } = await register('Member');
  const team = await createTeam(agent, 'Film Club');
  await setFederation(agent, team.page, 'enable');
  await follow(team.id);

  await postReview(agent, 'https://example.com/private', [team.id]);
  await setFederation(agent, '/user/Member', 'enable');
  const id = await postReview(agent, 'https://example.com/public', [team.id]);

  const boost = await waitForActivity(Announce);
  t.is(boost.objectId?.href, `${siteURL}/ap/reviews/${id}`);
  t.deepEqual(
    received.map(activity => activity.constructor.name),
    ['Announce'],
    'the review by the author before opting in is not boosted'
  );

  const edit = await agent.get(`/review/${id}/edit`);
  received = [];
  await agent
    .post(`/review/${id}/edit`)
    .type('form')
    .send({ _csrf: extractCSRF(edit.text), ...reviewFields('Edited.') });
  const undo = await waitForActivity(Undo);
  t.is((await undo.getObject())?.id?.href, boost.id?.href);
  t.truthy(await waitForActivity(Update), 'people who only follow the team receive edits');
  await waitFor(async () => (await service.store.countPosts(team.id)) === 0, 'boost removal');

  await postReview(agent, 'https://example.com/another', [team.id]);
  await waitForActivity(Announce);
  received = [];
  await setFederation(agent, '/user/Member', 'disable');
  const deletion = await waitForActivity(Delete);
  t.is(deletion.objectId?.href, `${siteURL}/ap/actors/${user.id}`);
  t.is(await service.store.countPosts(team.id), 0);
});

test.serial('Teams publish their own blog posts', async t => {
  const { agent, user } = await register('Blogger');
  const team = await createTeam(agent, 'Chess Club');
  const oldPostID = await createBlogPost(agent, team.page, 'Old news.');
  await setFederation(agent, team.page, 'enable');
  await follow(team.id);
  await submit(agent, `${team.page}/post/${oldPostID}/edit`, blogPostFields('Changed.'));

  // The author has not opted in, which does not matter for blog posts
  t.is(await FederationActor.find(user.id), null);
  const id = await createBlogPost(agent, team.page, 'We meet on *Monday*.');
  const create = await waitForActivity(Create);
  const note = (await create.getObject()) as Note;
  const noteURL = `${siteURL}/ap/posts/${id}`;
  t.is(received.length, 1, 'the post from before opting in is not sent');
  t.is(note.updated, null, 'new content is not marked as edited');
  t.is(note.id?.href, noteURL);
  t.is(create.actorId?.href, `${siteURL}/ap/actors/${team.id}`);
  t.is(note.attributionId?.href, create.actorId?.href);
  t.true(
    String(note.content).startsWith(
      '<p><strong>Club news</strong></p><p>By Blogger</p><p>We meet on Monday.</p>'
    )
  );

  const get = (path: string) => supertest(app).get(path).set('Accept', 'application/activity+json');
  t.is(JSON.parse((await get(`/ap/posts/${id}`).expect(200)).text).type, 'Note');
  await get(`/ap/reviews/${id}`).expect(404);
  await get(`/ap/posts/${oldPostID}`).expect(404);
  const outbox = JSON.parse((await get(`/ap/actors/${team.id}/outbox`).expect(200)).text);
  t.is(outbox.totalItems, 1);
  t.true(JSON.stringify(outbox).includes(noteURL));
  const permalink = `/team/${team.id}/post/${id}`;
  t.is(note.url?.toString(), siteURL + permalink);
  await supertest(app)
    .get(`/ap/posts/${id}`)
    .set('Accept', 'text/html')
    .expect(302)
    .expect('Location', permalink);
  await supertest(app).get(permalink).redirects(1).expect(200);

  await submit(agent, `${team.page}/post/${id}/edit`, blogPostFields('We meet on Tuesday.'));
  const edited = (await (await waitForActivity(Update)).getObject()) as Note;
  t.is(edited.id?.href, noteURL);
  t.true(String(edited.content).includes('Tuesday'));
  t.truthy(edited.updated);

  await submit(agent, `${team.page}/post/${id}/delete`, { 'delete-action': 'delete' });
  t.is((await waitForActivity(Delete)).objectId?.href, noteURL);
  await waitFor(async () => (await service.store.countPosts(team.id)) === 0, 'post removal');
});

test.serial('Unfollowing is respected, and unsigned requests are rejected', async t => {
  const { agent, user } = await register('Followed');
  await setFederation(agent, '/user/Followed', 'enable');
  await follow(user.id);

  const actor = `${siteURL}/ap/actors/${user.id}`;
  const forged = await fetch(`${actor}/inbox`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/activity+json' },
    body: JSON.stringify({
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${remoteURL}/follows/forged`,
      type: 'Follow',
      actor: `${remoteURL}/people/mallory`,
      object: actor,
    }),
  });
  t.is(forged.status, 401);
  t.is(await service.store.countFollowers(user.id), 1);

  const followers = await supertest(app)
    .get(`/ap/actors/${user.id}/followers`)
    .set('Accept', 'application/activity+json')
    .expect(200);
  t.is(JSON.parse(followers.text).totalItems, 1);
  t.false(followers.text.includes(remoteURL));

  await sendFromRemote(
    user.id,
    (sender, target) =>
      new Undo({
        id: new URL(`${remoteURL}/undo/1`),
        actor: sender,
        object: buildFollow(sender, target),
      })
  );
  await waitFor(async () => (await service.store.countFollowers(user.id)) === 0, 'unfollow');
});
