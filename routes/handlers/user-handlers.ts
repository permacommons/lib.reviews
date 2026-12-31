import escapeHTML from 'escape-html';
import { RevisionConflictError } from 'rev-dal/lib/errors';
import type { MultilingualRichText } from 'rev-dal/lib/ml-string';
import type { TeamInstance } from '../../models/manifests/team.ts';
import type { UserInstance } from '../../models/manifests/user.ts';
import type { UserMetaInstance } from '../../models/manifests/user-meta.ts';
import Review from '../../models/review.ts';
import User from '../../models/user.ts';
import UserMeta from '../../models/user-meta.ts';
import type { HandlerNext, HandlerRequest, HandlerResponse } from '../../types/http/handlers.ts';
import { coerceDate } from '../../util/date.ts';
import debug from '../../util/debug.ts';
import frontendMessages from '../../util/frontend-messages.ts';
import hasErrorName from '../../util/has-error-name.ts';
import md from '../../util/md.ts';
import {
  flashEditConflict,
  getSubmittedRevID,
  hasEditConflict,
} from '../helpers/edit-conflicts.ts';
import { getFederationInfo } from '../helpers/federation.ts';
import feeds from '../helpers/feeds.ts';
import render from '../helpers/render.ts';
import reviewHandlers from './review-handlers.ts';

const userHandlers = {
  async processEdit(req: HandlerRequest, res: HandlerResponse, next: HandlerNext) {
    const { name = '' } = req.params;

    try {
      const user = await User.findByURLName(name, {
        withData: true,
      });

      const { user: viewer } = req;
      user.populateUserInfo(viewer);
      if (!viewer || !user.userCanEditMetadata) return render.permissionError(req, res);

      const bio = typeof req.body['bio-text'] === 'string' ? req.body['bio-text'] : undefined;
      const bioLanguage =
        typeof req.body['bio-language'] === 'string' ? req.body['bio-language'] : undefined;
      if (bio === undefined || bioLanguage === undefined) {
        req.flash('pageErrors', req.__('data missing'));
        return res.redirect(`/user/${user.urlName}/edit/bio`);
      }

      if (user.meta === undefined || user.meta === null || user.meta.bio === undefined) {
        const bioObj = {
          bio: {
            text: { [bioLanguage]: escapeHTML(bio) },
            html: { [bioLanguage]: md.render(bio, { language: req.locale }) },
          },
          originalLanguage: bioLanguage,
        };

        await User.createBio(user, bioObj);
        userHandlers.federateProfile(req, user.id);
        req.flash('pageMessages', req.__('edit saved'));
        res.redirect(`/user/${user.urlName}`);
      } else {
        const meta = user.meta as UserMetaInstance;

        // Show the bio form again, based on the current version of the bio
        const showConflict = async () => {
          const pageUser = await User.findByURLName(name, { withData: true, withTeams: true });
          pageUser.populateUserInfo(req.user);
          flashEditConflict(req, `/user/${pageUser.urlName}`);
          res.status(409);
          await userHandlers.sendUserPage(req, res, pageUser, {
            editBio: true,
            bioForm: { text: bio },
            bioRevID: (pageUser.meta as UserMetaInstance | undefined)?._revID,
          });
        };

        const conflict = await hasEditConflict(
          UserMeta,
          meta,
          getSubmittedRevID(req.body),
          rev => rev.bio?.text?.[bioLanguage]
        );
        if (conflict) return await showConflict();

        const metaRev = await meta.newRevision(viewer, {
          tags: ['update-bio-via-user'],
        });

        const existingBio = metaRev.bio;
        const bioData: Required<MultilingualRichText> = {
          text: existingBio?.text ?? {},
          html: existingBio?.html ?? {},
        };
        bioData.text[bioLanguage] = escapeHTML(bio);
        bioData.html[bioLanguage] = md.render(bio, { language: req.locale });
        metaRev.bio = bioData;

        try {
          await metaRev.save();
        } catch (error) {
          // Another save landed between the conflict check and this one
          if (error instanceof RevisionConflictError) return await showConflict();
          throw error;
        }
        userHandlers.federateProfile(req, user.id);
        req.flash('pageMessages', req.__('edit saved'));
        res.redirect(`/user/${user.urlName}`);
      }
    } catch (error) {
      return userHandlers.getUserNotFoundHandler(req, res, next, name)(error);
    }
  },

  // Send a changed bio to followers on other servers
  federateProfile(req: HandlerRequest, userID: string) {
    req.app.locals.federation
      ?.profileEdited(userID)
      .catch(error => debug.error('Could not federate user profile', error));
  },

  getUserHandler({ editBio = false }: { editBio?: boolean } = {}) {
    return async (req: HandlerRequest, res: HandlerResponse, next: HandlerNext) => {
      const { name = '' } = req.params;
      try {
        const user = await User.findByURLName(name, {
          withData: true,
          withTeams: true,
        });

        user.populateUserInfo(req.user);

        if (editBio && !user.userCanEditMetadata) return render.permissionError(req, res);

        if (decodeURIComponent(user.urlName ?? '') !== name)
          return res.redirect(`/user/${user.urlName}`);

        await userHandlers.sendUserPage(req, res, user, {
          editBio,
          bioRevID: editBio ? user.meta?._revID : undefined,
        });
      } catch (error) {
        return userHandlers.getUserNotFoundHandler(req, res, next, name)(error);
      }
    };
  },

  // Render a user's page, optionally with the bio form
  async sendUserPage(
    req: HandlerRequest,
    res: HandlerResponse,
    user: UserInstance,
    options: { editBio: boolean; bioForm?: { text: string }; bioRevID?: string }
  ) {
    const result = await Review.getFeed({
      createdBy: user.id,
      limit: 3,
      withThing: true,
      withTeams: true,
    });

    let feedItems = result.feedItems;
    let offsetDate = result.offsetDate;

    for (let item of feedItems) {
      item.populateUserInfo(req.user);
      if (item.thing) {
        item.thing.populateUserInfo(req.user);
      }

      // Compute isLongReview flag for collapsible pattern
      const htmlContent = item.html?.[item.originalLanguage || 'en'] || '';
      item.isLongReview = htmlContent.length > 500;
    }

    let edit = {
      bio: options.editBio,
    };

    let loadEditor = options.editBio;

    // For easy lookup in template
    const modOf: Record<string, boolean> = {};
    (user.moderatorOf as TeamInstance[] | undefined)?.forEach(t => (modOf[t.id] = true));

    const founderOf: Record<string, boolean> = {};
    (user.teams as TeamInstance[] | undefined)?.forEach(t => {
      if (t.createdBy && t.createdBy == user.id) founderOf[t.id] = true;
    });

    let pageErrors = req.flash('pageErrors');
    let pageMessages = req.flash('pageMessages');

    let embeddedFeeds = feeds.getEmbeddedFeeds(req, {
      atomURLPrefix: `/user/${user.urlName}/feed/atom`,
      atomURLTitleKey: 'atom feed of reviews by this user',
    });

    let paginationURL;
    if (offsetDate) paginationURL = `/user/${user.urlName}/feed/before/${offsetDate.toISOString()}`;

    const isOwnPage = req.user?.id === user.id;
    const federationInfo = await getFederationInfo(
      req,
      'user',
      user.id,
      user.urlName ?? '',
      isOwnPage
    );

    render.template(
      req,
      res,
      'user',
      {
        titleKey: 'user',
        titleParam: user.displayName,
        deferPageHeader: true, // two-col layout
        userInfo: user,
        isOwnPage,
        federationInfo,
        feedItems,
        edit,
        scripts: loadEditor ? ['user', 'editor'] : ['user'],
        pageErrors,
        pageMessages,
        teams: user.teams,
        modOf,
        founderOf,
        paginationURL,
        embeddedFeeds,
        bioForm: options.bioForm,
        bioRevID: options.bioRevID,
      },
      {
        messages: loadEditor
          ? frontendMessages.getEditorMessages(typeof req.locale === 'string' ? req.locale : 'en')
          : {},
      }
    );
  },

  getUserFeedHandler({ format }: { format?: string } = {}) {
    return async (req: HandlerRequest, res: HandlerResponse, next: HandlerNext) => {
      const { name = '' } = req.params;
      const offsetDate = coerceDate(req.params.utcisodate);

      try {
        const user = await User.findByURLName(name);

        if (decodeURIComponent(user.urlName ?? '') !== name) {
          // Redirect to chosen display form
          return res.redirect(
            `/user/${user.urlName}/feed` + (offsetDate ? `/before/${offsetDate.toISOString()}` : '')
          );
        }

        reviewHandlers.getFeedHandler({
          format,
          titleKey: 'user feed',
          titleParam: user.displayName,
          createdBy: user.id,
          paginationURL: `/user/${user.urlName}/feed/before/%isodate`,
          deferPageHeader: true,
          atomURLPrefix: `/user/${user.urlName}/feed/atom`,
          atomURLTitleKey: 'atom feed of reviews by this user',
          htmlURL: `/user/${user.urlName}/feed`,
          extraVars: {
            userURL: `/user/${user.urlName}`,
            userInfo: user,
          },
        })(req, res, next);
      } catch (error) {
        return userHandlers.getUserNotFoundHandler(req, res, next, name)(error);
      }
    };
  },

  sendUserNotFound(req: HandlerRequest, res: HandlerResponse, name: string) {
    res.status(404);
    render.template(req, res, 'no-user', {
      titleKey: 'user not found',
      name: escapeHTML(name),
    });
  },

  getUserNotFoundHandler(
    req: HandlerRequest,
    res: HandlerResponse,
    next: HandlerNext,
    name: string
  ) {
    return (error: unknown) => {
      if (hasErrorName(error, 'DocumentNotFound', 'DocumentNotFoundError'))
        userHandlers.sendUserNotFound(req, res, name);
      else return next(error);
    };
  },
};

export default userHandlers;
