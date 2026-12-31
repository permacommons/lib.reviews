import { randomUUID } from 'node:crypto';
import test from 'ava';
import type { Express } from 'express';
import supertest from 'supertest';
import { registerTestUser } from './helpers/integration-helpers.ts';
import { mockSearch, unmockSearch } from './helpers/mock-search.ts';
import { required } from './helpers/required.ts';
import { setupPostgresTest } from './helpers/setup-postgres-test.ts';
import type { FileModel, ReviewModel, ThingModel, UserModel } from './types/models.ts';

const loadAppModule = () => import('../app.ts');

mockSearch();

const { dalFixture, bootstrapPromise } = setupPostgresTest(test, {
  schemaNamespace: 'upload_filenames',
  cleanupTables: ['thing_files', 'reviews', 'things', 'files', 'users'],
});

const HOSTILE_NAME = `a" onerror="alert(1)'<i>&.png`;
const ESCAPED_NAME = 'a&quot; onerror=&quot;alert(1)&#39;&lt;i&gt;&amp;.png';
// Handlebars uses different entities, and also escapes `=`
const TEMPLATE_ESCAPED_NAME = 'a&quot; onerror&#x3D;&quot;alert(1)&#x27;&lt;i&gt;&amp;.png';
// `'` is left as is by URL encoding, so it is HTML-escaped on top
const FILE_URL = '/static/uploads/a%22%20onerror%3D%22alert(1)&#39;%3Ci%3E%26.png';

let User: UserModel;
let Thing: ThingModel;
let File: FileModel;
let Review: ReviewModel;
let app: Express;

test.before(async () => {
  await bootstrapPromise;

  ({ User, Thing, File, Review } = await dalFixture.initializeModels([
    { key: 'users', alias: 'User' },
    { key: 'things', alias: 'Thing' },
    { key: 'files', alias: 'File' },
    { key: 'reviews', alias: 'Review' },
  ]));

  const { default: getApp, resetAppForTesting } = await loadAppModule();
  if (typeof resetAppForTesting === 'function') await resetAppForTesting();
  app = await getApp();
});

/** Create a file with a hostile name, attached to a review subject. */
const createHostileFile = async () => {
  const agent = supertest.agent(app);
  const username = `Uploader ${randomUUID().slice(0, 8)}`;
  await registerTestUser(agent, { username });
  const user = required(
    await User.filterWhere({ canonicalName: username.toUpperCase() }).first(),
    'user'
  );

  const file = await File.createFirstRevision(user, { tags: ['create'] });
  Object.assign(file, {
    name: HOSTILE_NAME,
    description: { en: 'Test file' },
    uploadedBy: user.id,
    uploadedOn: new Date(),
    mimeType: 'image/png',
    license: 'cc-0',
    completed: true,
  });
  await file.save();

  const thing = await Thing.createFirstRevision(user, { tags: ['create'] });
  Object.assign(thing, {
    urls: ['https://example.com/upload-filenames'],
    label: { en: 'Thing with a file' },
    createdOn: new Date(),
    createdBy: user.id,
  });
  await thing.save();
  await Thing.addManyRelated('files', thing.id, [file.id]);

  const review = await Review.createFirstRevision(user, { tags: ['create'] });
  Object.assign(review, {
    thingID: thing.id,
    title: { en: 'Test review' },
    text: { en: 'Text' },
    html: { en: '<p>Text</p>' },
    starRating: 3,
    originalLanguage: 'en',
    createdOn: new Date(),
    createdBy: user.id,
  });
  await review.save();

  return { agent, fileID: file.id, thingID: thing.id, reviewID: review.id };
};

test.after.always(async () => {
  unmockSearch();
  const { resetAppForTesting } = await loadAppModule();
  if (typeof resetAppForTesting === 'function') await resetAppForTesting();
  await dalFixture.cleanup();
});

const pages: Array<
  [string, (ids: Record<'fileID' | 'thingID' | 'reviewID', string>) => string, string[]]
> = [
  ['file list', () => '/files', [`src="${FILE_URL}"`, `<a href="${FILE_URL}">${ESCAPED_NAME}</a>`]],
  [
    'file deletion form',
    ({ fileID }) => `/file/${fileID}/delete`,
    [`src="${FILE_URL}"`, `<a href="${FILE_URL}" target="_blank">${TEMPLATE_ESCAPED_NAME}</a>`],
  ],
  ['review subject', ({ thingID }) => `/${thingID}`, [`<a href="${FILE_URL}">${ESCAPED_NAME}</a>`]],
  ['review form', ({ reviewID }) => `/review/${reviewID}/edit`, [`>${TEMPLATE_ESCAPED_NAME}: `]],
];

for (const [name, getPath, expected] of pages)
  test.serial(`File names are escaped: ${name}`, async t => {
    const { agent, ...ids } = await createHostileFile();
    const { status, text } = await agent.get(getPath(ids));
    t.is(status, 200);
    t.false(text.includes('a" onerror='), 'Name must not break out of an attribute');
    t.false(text.includes('<i>&.png'), 'Name must not add tags');
    for (const html of expected) t.true(text.includes(html), `Page should contain ${html}`);
  });

test('Names of new uploads contain no HTML special characters', async t => {
  const { assignFilename } = await import('../routes/uploads.ts');
  const getName = (originalname: string) =>
    new Promise<string>((resolve, reject) =>
      assignFilename({} as never, { originalname, filename: '' }, (error, name) =>
        error || !name ? reject(error ?? new Error('No name assigned')) : resolve(name)
      )
    );

  t.regex(await getName(HOSTILE_NAME), /^a onerror=alert\(1\)i-\d+\.png$/);
  t.regex(await getName('photo.p"n<g'), /^photo-\d+\.png$/);
  t.regex(await getName('Übersicht (1).jpg'), /^Übersicht \(1\)-\d+\.jpg$/);
});
