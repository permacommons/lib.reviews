import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { Router } from 'express';

import File, { type FileFeedResult, type FileInstance } from '../models/file.ts';
import type { HandlerNext, HandlerRequest, HandlerResponse } from '../types/http/handlers.ts';
import { coerceDate } from '../util/date.ts';
import getResourceErrorHandler from './handlers/resource-error-handler.ts';
import render from './helpers/render.ts';

type FilesRouteRequest<Params extends Record<string, string> = Record<string, string>> =
  HandlerRequest<Params>;
type FilesRouteResponse = HandlerResponse;

const router = Router();

const rename = promisify(fs.rename);

router.get('/files', (req: FilesRouteRequest, res: FilesRouteResponse, next: HandlerNext) => {
  File.getFileFeed()
    .then(feed => showFiles(req, res, feed))
    .catch(next);
});

router.get(
  '/files/before/:utcisodate',
  (req: FilesRouteRequest<{ utcisodate: string }>, res: FilesRouteResponse, next: HandlerNext) => {
    const offsetDate = coerceDate(req.params.utcisodate);

    File.getFileFeed({ offsetDate })
      .then(feed => showFiles(req, res, feed))
      .catch(next);
  }
);

function showFiles(
  req: FilesRouteRequest,
  res: FilesRouteResponse,
  feed: FileFeedResult<FileInstance>
) {
  feed.items.forEach(file => file.populateUserInfo(req.user));
  render.template(req, res, 'files', {
    titleKey: 'uploaded files title',
    files: feed.items,
    paginationURL: feed.offsetDate ? `/files/before/${feed.offsetDate.toISOString()}` : null,
    singleColumn: true,
  });
}

router.get(
  '/file/:id/delete',
  (req: FilesRouteRequest<{ id: string }>, res: FilesRouteResponse, next: HandlerNext) => {
    const { id } = req.params;
    File.getNotStaleOrDeleted(id)
      .then(file => {
        const titleKey = 'delete file';
        file.populateUserInfo(req.user);
        if (!file.userCanDelete) return render.permissionError(req, res, { titleKey });

        render.template(req, res, 'delete-file', {
          file,
          titleKey,
          singleColumn: true,
        });
      })
      .catch(getResourceErrorHandler(req, res, next, 'file', id));
  }
);

router.post(
  '/file/:id/delete',
  (req: FilesRouteRequest<{ id: string }>, res: FilesRouteResponse, next: HandlerNext) => {
    const { id } = req.params;
    File.getNotStaleOrDeleted(id)
      .then(file => {
        const titleKey = 'file deleted';
        const { user } = req;
        file.populateUserInfo(user);
        if (!user || !file.userCanDelete) return render.permissionError(req, res, { titleKey });

        deleteFile(req, file, user)
          .then(() => {
            render.template(req, res, 'file-deleted', {
              file,
              titleKey,
            });
          })
          .catch(next);
      })
      .catch(getResourceErrorHandler(req, res, next, 'file', id));
  }
);

async function deleteFile(req: FilesRouteRequest, file: FileInstance, user: Express.User) {
  const { uploadsDir, deletedDir } = req.app.locals.paths as {
    uploadsDir: string;
    deletedDir: string;
  };

  const { name } = file;
  if (!name) throw new Error(`File record ${file.id} does not have a filename.`);

  const oldPath = path.join(uploadsDir, name);
  const newPath = path.join(deletedDir, name);

  await file.deleteAllRevisions(user);
  await rename(oldPath, newPath);
}

export default router;
