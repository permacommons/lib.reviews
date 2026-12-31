import escapeHTML from 'escape-html';
import type Token from 'markdown-it/lib/token.mjs';
import md from '../md.ts';

/** Default post length on Mastodon, applied to the visible text of a post. */
export const MAX_POST_LENGTH = 500;

const MAX_SUBJECT_LENGTH = 120;
const MAX_TITLE_LENGTH = 150;
const MAX_BYLINE_LENGTH = 100;
const PARAGRAPH_BREAK = '\n\n';
const TRUNCATION_MARK = ' …';
// Shorter fragments of a further paragraph are not worth showing
const MIN_FRAGMENT_LENGTH = 40;
// Prefer ending on a full sentence if that fills at least this much of the space
const MIN_SENTENCE_FILL = 0.6;

interface PostContentOptions {
  title: string;
  /** Unescaped markdown source of the full text */
  markdown: string;
  language: string;
  /** Permanent URL of the full text */
  url: string;
}

export interface ReviewContentOptions extends PostContentOptions {
  /** Name of the review subject */
  subject: string;
  starRating: number;
}

export interface BlogPostContentOptions extends PostContentOptions {
  /** Localized credit to the author; empty if the author is unknown */
  byline: string;
}

interface HeaderLine {
  text: string;
  isTitle?: boolean;
}

export interface PostContent {
  html: string;
  /** Visible text, never longer than `MAX_POST_LENGTH` */
  text: string;
}

const getInlineText = (token: Token): string =>
  (token.children ?? [])
    .map(child => {
      if (child.type === 'text' || child.type === 'code_inline') return child.content;
      if (child.type === 'softbreak' || child.type === 'hardbreak') return ' ';
      return '';
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Extract the author's own prose from markdown. Content behind spoiler, NSFW
 * and custom warnings is never included. Media, code and tables are omitted, as
 * are headings and quotations unless there is no other text.
 *
 * @param markdown - Unescaped markdown source
 * @returns Plain text paragraphs
 */
export function extractParagraphs(markdown: string): string[] {
  const prose: string[] = [];
  const secondary: string[] = [];
  const open = { container_warning: 0, blockquote: 0, table: 0, heading: 0 };
  let isListItemStart = false;

  for (const token of md.parse(markdown, {})) {
    const name = token.type.replace(/_(open|close)$/, '');
    if (name in open) open[name as keyof typeof open] += token.nesting;
    if (name === 'list_item') isListItemStart = token.nesting === 1;
    if (token.type !== 'inline' || open.container_warning || open.table) continue;

    const text = getInlineText(token);
    if (!text) continue;
    const paragraph = isListItemStart ? `• ${text}` : text;
    isListItemStart = false;
    (open.blockquote || open.heading ? secondary : prose).push(paragraph);
  }
  return prose.length ? prose : secondary;
}

function takeSegments(
  text: string,
  maxLength: number,
  language: string,
  granularity: 'grapheme' | 'word' | 'sentence'
): string {
  let result = '';
  for (const { segment } of new Intl.Segmenter(language, { granularity }).segment(text)) {
    if ((result + segment).trimEnd().length > maxLength) break;
    result += segment;
  }
  return result.trimEnd();
}

const cutAtWord = (text: string, maxLength: number, language: string): string =>
  (
    takeSegments(text, maxLength, language, 'word') ||
    takeSegments(text, maxLength, language, 'grapheme')
  ).replace(/[\s,;:–—([-]+$/u, '');

const shorten = (text: string, maxLength: number, language: string): string =>
  text.length <= maxLength
    ? text
    : cutAtWord(text, maxLength - TRUNCATION_MARK.length, language) + TRUNCATION_MARK.trim();

/**
 * Fit paragraphs into a given length. Cuts at the end of a sentence where that
 * makes good use of the space, and otherwise between words.
 *
 * @param paragraphs - Plain text paragraphs
 * @param maxLength - Maximum length, including paragraph breaks
 * @param language - Language code used to find sentence and word boundaries
 * @returns Paragraphs that fit, ending in an ellipsis if text was left out
 */
export function excerpt(paragraphs: string[], maxLength: number, language: string): string[] {
  if (paragraphs.join(PARAGRAPH_BREAK).length <= maxLength) return paragraphs;

  const budget = maxLength - TRUNCATION_MARK.length;
  const result: string[] = [];
  let used = 0;

  for (const paragraph of paragraphs) {
    const separator = result.length ? PARAGRAPH_BREAK.length : 0;
    const available = budget - used - separator;
    if (paragraph.length <= available) {
      result.push(paragraph);
      used += separator + paragraph.length;
      continue;
    }

    if (result.length && available < MIN_FRAGMENT_LENGTH) break;
    const sentences = takeSegments(paragraph, available, language, 'sentence');
    const endsWell = sentences && used + separator + sentences.length >= budget * MIN_SENTENCE_FILL;
    const fragment = endsWell ? sentences : cutAtWord(paragraph, available, language);
    if (fragment) result.push(fragment);
    break;
  }

  const last = result.pop();
  // An ellipsis directly follows an unfinished sentence, but is set apart from a finished one
  if (last) result.push(last + (/[\p{L}\p{N}]$/u.test(last) ? '…' : TRUNCATION_MARK));
  return result;
}

// Combine header lines, as much of the text as fits, and a link to the full text
function composePost(
  header: HeaderLine[],
  { markdown, language, url }: PostContentOptions
): PostContent {
  const headerTexts = header.map(line => line.text);
  const fixedLength = [...headerTexts, '', url].join(PARAGRAPH_BREAK).length;
  const body = excerpt(extractParagraphs(markdown), MAX_POST_LENGTH - fixedLength, language);

  const scheme = url.match(/^https?:\/\//)?.[0] ?? '';
  // Mastodon hides the "invisible" part of a link; other software shows all of it
  const link =
    `<a href="${escapeHTML(url)}" rel="noopener"><span class="invisible">${scheme}</span>` +
    `${escapeHTML(url.slice(scheme.length))}</a>`;

  return {
    text: [...headerTexts, ...body, url].join(PARAGRAPH_BREAK),
    html: [
      ...header.map(({ text, isTitle }) =>
        isTitle ? `<strong>${escapeHTML(text)}</strong>` : escapeHTML(text)
      ),
      ...body.map(paragraph => escapeHTML(paragraph)),
      link,
    ]
      .map(paragraph => `<p>${paragraph}</p>`)
      .join(''),
  };
}

/**
 * Compose the body of a fediverse post for a review: subject and rating, title,
 * as much of the review as fits, and a link to the full text.
 *
 * @param options - Review data in a single language
 * @returns Post content as HTML and as the equivalent visible text
 */
export function buildReviewContent(options: ReviewContentOptions): PostContent {
  const { starRating, language } = options;
  const subject = shorten(options.subject.trim(), MAX_SUBJECT_LENGTH, language);
  const title = shorten(options.title.trim(), MAX_TITLE_LENGTH, language);
  const stars = `${'★'.repeat(starRating)}${'☆'.repeat(5 - starRating)} (${starRating}/5)`;

  const header: HeaderLine[] = [{ text: `${subject} ${stars}` }];
  if (title && title.toLowerCase() !== subject.toLowerCase())
    header.push({ text: title, isTitle: true });
  return composePost(header, options);
}

/**
 * Compose the body of a fediverse post for a team's blog post: title, author, as
 * much of the text as fits, and a link to the full text.
 *
 * @param options - Blog post data in a single language
 * @returns Post content as HTML and as the equivalent visible text
 */
export function buildBlogPostContent(options: BlogPostContentOptions): PostContent {
  const { language } = options;
  const title = shorten(options.title.trim(), MAX_TITLE_LENGTH, language);
  const byline = shorten(options.byline.trim(), MAX_BYLINE_LENGTH, language);

  const header: HeaderLine[] = [];
  if (title) header.push({ text: title, isTitle: true });
  if (byline) header.push({ text: byline });
  return composePost(header, options);
}
