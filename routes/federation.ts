import { Router } from 'express';
import isUUID from 'is-uuid';
import BlogPost from '../models/blog-post.ts';
import FederationActor, { type ActorKind } from '../models/federation-actor.ts';
import User from '../models/user.ts';
import type { HandlerNext, HandlerRequest, HandlerResponse } from '../types/http/handlers.ts';
import getResourceErrorHandler from './handlers/resource-error-handler.ts';
import userHandlers from './handlers/user-handlers.ts';
import render from './helpers/render.ts';
import slugs from './helpers/slugs.ts';

const router = Router();

async function updateSetting(
  req: HandlerRequest,
  res: HandlerResponse,
  kind: ActorKind,
  id: string,
  name: string,
  returnTo: string
): Promise<void> {
  const service = req.app.locals.federation;
  if (!service) return res.redirect(returnTo);

  if (req.body?.['federation-action'] === 'enable') {
    await service.enable(kind, id, name);
    req.flash('pageMessages', req.__('fediverse enabled'));
  } else if (req.body?.['federation-action'] === 'disable') {
    await service.disable(id);
    req.flash('pageMessages', req.__('fediverse disabled'));
  }
  res.redirect(returnTo);
}

router.post(
  '/user/:name/federation',
  async (req: HandlerRequest, res: HandlerResponse, next: HandlerNext) => {
    const { name = '' } = req.params;
    try {
      const user = await User.findByURLName(name);
      // Only users themselves can decide to have an account in their name
      if (req.user?.id !== user.id) return render.permissionError(req, res);
      await updateSetting(req, res, 'user', user.id, user.displayName, `/user/${user.urlName}`);
    } catch (error) {
      return userHandlers.getUserNotFoundHandler(req, res, next, name)(error);
    }
  }
);

router.post(
  '/team/:id/federation',
  async (req: HandlerRequest, res: HandlerResponse, next: HandlerNext) => {
    const { id = '' } = req.params;
    try {
      const team = await slugs.resolveAndLoadTeam(req, res, id);
      team.populateUserInfo(req.user);
      if (!team.userCanEdit) return render.permissionError(req, res);
      const urlID = String(team.urlID);
      await updateSetting(
        req,
        res,
        'team',
        team.id,
        team.canonicalSlugName ?? '',
        `/team/${urlID}`
      );
    } catch (error) {
      return getResourceErrorHandler(req, res, next, 'team', id)(error);
    }
  }
);

// Browsers that request a federated object are sent to the corresponding page

router.get('/ap/reviews/:id', (req: HandlerRequest, res: HandlerResponse, next: HandlerNext) => {
  if (!req.accepts('html')) return next();
  res.redirect(`/review/${encodeURIComponent(req.params.id ?? '')}`);
});

router.get(
  '/ap/posts/:id',
  async (req: HandlerRequest, res: HandlerResponse, next: HandlerNext) => {
    const { id = '' } = req.params;
    if (!isUUID.v4(id) || !req.accepts('html')) return next();
    try {
      const blogPost = await BlogPost.getWithCreator(id);
      return blogPost ? res.redirect(`/team/${blogPost.teamID}/post/${blogPost.id}`) : next();
    } catch (error) {
      return getResourceErrorHandler(req, res, next, 'post', id)(error);
    }
  }
);

router.get(
  '/ap/actors/:id',
  async (req: HandlerRequest, res: HandlerResponse, next: HandlerNext) => {
    const { id = '' } = req.params;
    if (!isUUID.v4(id) || !req.accepts('html')) return next();
    try {
      const [actor] = await FederationActor.findEnabled([id]);
      if (!actor) return next();
      if (actor.kind === 'team') return res.redirect(`/team/${actor.id}`);
      const user = await User.get(actor.id);
      return res.redirect(`/user/${user.urlName}`);
    } catch (error) {
      return next(error);
    }
  }
);

export default router;
