import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { Router } from 'express';
import languages from '../locales/languages.ts';
import type { HandlerNext, HandlerRequest, HandlerResponse } from '../types/http/handlers.ts';
import { extractHeadings } from './helpers/headings.ts';
import render from './helpers/render.ts';

type PagesRouteRequest = HandlerRequest;
type PagesRouteResponse = HandlerResponse;
type LocaleCodeWithUndetermined = LibReviews.LocaleCodeWithUndetermined;

const router = Router();

const stat = promisify(fs.stat);

router.get('/terms', (req: PagesRouteRequest, res: PagesRouteResponse, next: HandlerNext) => {
  resolveMultilingualTemplate('terms', req.locale, req.app.locals.paths.runtimeRoot)
    .then(async templateName => {
      const toc = await extractHeadings(templateName, req.app.locals.paths.runtimeRoot);
      render.template(req, res, templateName, {
        deferPageHeader: true,
        titleKey: 'terms',
        toc,
      });
    })
    .catch(next);
});

router.get('/faq', (req: PagesRouteRequest, res: PagesRouteResponse, next: HandlerNext) => {
  resolveMultilingualTemplate('faq', req.locale, req.app.locals.paths.runtimeRoot)
    .then(async templateName => {
      const toc = await extractHeadings(templateName, req.app.locals.paths.runtimeRoot);
      render.template(req, res, templateName, {
        deferPageHeader: true,
        titleKey: 'faq',
        toc,
      });
    })
    .catch(next);
});

// Detects the best available template in the multilingual templates directory
// for a given locale.
async function resolveMultilingualTemplate(
  templateName: string,
  locale: string | undefined,
  runtimeRoot: string
): Promise<string> {
  let templateLanguages = languages.getFallbacks(locale ?? 'und');

  // Add the request language itself if not already a default fallback
  if (locale && !templateLanguages.includes(locale as LocaleCodeWithUndetermined))
    templateLanguages.unshift(locale as LocaleCodeWithUndetermined);

  const getRelPath = (language: string) => `multilingual/${templateName}-${language}`,
    getAbsPath = (relPath: string) => path.join(runtimeRoot, 'views', `${relPath}.hbs`);

  // Check existence of files, swallow errors
  const templateLookups = templateLanguages.map(language => {
    const relPath = getRelPath(language),
      absPath = getAbsPath(relPath);
    return stat(absPath)
      .then(_r => relPath)
      .catch(_e => null);
  });

  const templates = await Promise.all(templateLookups);
  for (let template of templates) if (template) return template;

  let langStr = templateLanguages.join(', ');
  throw new Error(
    `Template ${templateName} does not appear to exist in any of these languages: ${langStr}`
  );
}
export default router;
