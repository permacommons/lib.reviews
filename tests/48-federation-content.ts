import test from 'ava';
import { deriveHandle } from '../util/federation/handles.ts';
import {
  buildBlogPostContent,
  buildReviewContent,
  excerpt,
  extractParagraphs,
  MAX_POST_LENGTH,
} from '../util/federation/post-content.ts';

const ID = '1b4e28ba-2fa1-4d25-883f-0016d3cca427';

const options = {
  subject: 'The Left Hand of Darkness',
  title: 'Still remarkable',
  starRating: 4,
  markdown: 'A short review.',
  language: 'en',
  url: `https://lib.reviews/review/${ID}`,
};

test('Short reviews are included in full', t => {
  const { text, html } = buildReviewContent(options);
  t.is(
    text,
    `The Left Hand of Darkness ★★★★☆ (4/5)\n\nStill remarkable\n\nA short review.\n\n${options.url}`
  );
  t.true(html.includes('<p><strong>Still remarkable</strong></p><p>A short review.</p>'));
  t.true(html.includes(`<a href="${options.url}"`));
});

test('Posts never exceed the maximum length', t => {
  const texts = [
    'One sentence follows another. '.repeat(60),
    'word '.repeat(400),
    'x'.repeat(3000),
    '这是一个很长的评论。'.repeat(200),
    '👩‍👩‍👧‍👦'.repeat(300),
    'A paragraph of modest length.\n\n'.repeat(60),
  ];
  for (const markdown of texts) {
    for (const long of [false, true]) {
      const { text } = buildReviewContent({
        ...options,
        markdown,
        ...(long ? { subject: 'Subject '.repeat(40), title: 'Title '.repeat(40) } : {}),
      });
      t.true(text.length <= MAX_POST_LENGTH, `${text.length} characters`);
      t.true(text.includes('…'));
      t.true(text.endsWith(options.url));
      if (!long) t.true(text.length > MAX_POST_LENGTH * 0.6, `only ${text.length} characters`);
      t.notThrows(() => encodeURIComponent(text), 'no split surrogate pairs');
    }
  }
});

test('Excerpts prefer to end on a full sentence', t => {
  const text = 'The first sentence is here. The second one is as well. The third is cut.';
  t.deepEqual(excerpt([text], 65, 'en'), [
    'The first sentence is here. The second one is as well. …',
  ]);
  t.deepEqual(excerpt(['Unbroken text without any stop at all'], 20, 'en'), ['Unbroken text…']);
});

test('Excerpts keep paragraphs and drop fragments that are too short', t => {
  t.deepEqual(excerpt(['First paragraph.', 'Second paragraph, which is longer.'], 40, 'en'), [
    'First paragraph. …',
  ]);
});

test('Content behind warnings is never extracted', t => {
  const markdown =
    'Before.\n\n::: spoiler\nThe butler did it.\n:::\n\n' +
    '::: warning Gore\n> Quoted gore\n\n- Listed gore\n:::\n\nAfter.';
  t.deepEqual(extractParagraphs(markdown), ['Before.', 'After.']);
  t.deepEqual(extractParagraphs('::: nsfw\nHidden\n:::'), []);
});

test('Formatting, media and quotations are reduced to the prose of the reviewer', t => {
  const markdown =
    '# Heading\n\n    code block\n\n![Alt text](https://example.com/a.png)\n\n> Someone else said this.\n\n' +
    'Some *emphasis*, a [link](https://example.com)\nand `code`.\n\n- One\n- Two';
  t.deepEqual(extractParagraphs(markdown), ['Some emphasis, a link and code.', '• One', '• Two']);
  t.deepEqual(extractParagraphs('> Only a quotation.'), ['Only a quotation.']);
});

test('Post content is escaped', t => {
  const { html } = buildReviewContent({
    ...options,
    subject: '<b>Subject</b>',
    title: '<script>',
    markdown: 'Use `<img onerror>` & more',
  });
  t.false(/<(b|script|img)/.test(html));
  t.true(html.includes('Use &lt;img onerror&gt; &amp; more'));
});

test('Blog posts credit their author and never exceed the maximum length', t => {
  const blogPost = {
    title: 'News <1>',
    byline: 'By Jane & Co.',
    markdown: 'We have news.',
    language: 'en',
    url: `https://lib.reviews/team/${ID}/post/${ID}`,
  };
  const { html } = buildBlogPostContent(blogPost);
  t.true(
    html.startsWith(
      '<p><strong>News &lt;1&gt;</strong></p><p>By Jane &amp; Co.</p><p>We have news.</p><p><a '
    )
  );
  t.true(buildBlogPostContent({ ...blogPost, byline: '' }).text.startsWith('News <1>\n\nWe have'));

  const { text } = buildBlogPostContent({
    ...blogPost,
    title: 'Title '.repeat(40),
    byline: `By ${'x'.repeat(200)}`,
    markdown: 'One sentence follows another. '.repeat(60),
  });
  t.true(text.length <= MAX_POST_LENGTH, `${text.length} characters`);
  t.true(text.includes('One sentence'));
  t.true(text.endsWith(blogPost.url));
});

test('Handles are valid and keep users and teams apart', t => {
  t.is(deriveHandle('user', 'Jane Doe', ID), 'Jane_Doe');
  t.is(deriveHandle('user', 'Zoë Sørensen', ID), 'Zoe_Sorensen');
  t.is(deriveHandle('user', "O'Neill (test)", ID), 'O_Neill_test');
  t.is(deriveHandle('user', 'Лев', ID), 'user-1b4e28ba');
  t.is(deriveHandle('user', 'Team-books', ID), 'Team_books');
  t.is(deriveHandle('team', 'book-club', ID), 'team-book-club');
  t.is(deriveHandle('team', '読書会', ID), 'team-1b4e28ba');
});
