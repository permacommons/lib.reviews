// External dependencies

import { resolve as resolveURL } from 'node:url';
import config from 'config';
import i18n from 'i18n';
import { RevisionConflictError } from 'rev-dal/lib/errors';
import type { MultilingualString } from 'rev-dal/lib/ml-string';
import { z } from 'zod';
import type { LocaleCodeWithUndetermined } from '../../locales/languages.ts';
import languages from '../../locales/languages.ts';
import BlogPostModel, { type BlogPostInstance } from '../../models/blog-post.ts';
import type { BlogPostData, BlogPostVirtual } from '../../models/manifests/blog-post.ts';
import type { TeamInstance } from '../../models/manifests/team.ts';
// Internal dependencies
import type { HandlerNext, HandlerRequest, HandlerResponse } from '../../types/http/handlers.ts';
import { getLatestDate } from '../../util/date.ts';
import debug from '../../util/debug.ts';
import frontendMessages from '../../util/frontend-messages.ts';
import {
  flashEditConflict,
  getSubmittedRevID,
  hasEditConflict,
  revIDField,
} from '../helpers/edit-conflicts.ts';
import feeds from '../helpers/feeds.ts';
import slugs from '../helpers/slugs.ts';
import {
  flashZodIssues,
  formatZodIssueMessage,
  safeParseField,
  validateLanguage,
} from '../helpers/zod-flash.ts';
import zodForms from '../helpers/zod-forms.ts';
import AbstractBREADProvider from './abstract-bread-provider.ts';

type BlogPostFormValues = Required<
  Pick<BlogPostData & BlogPostVirtual, 'title' | 'text' | 'html'>
> &
  Partial<Omit<BlogPostData & BlogPostVirtual, 'title' | 'text' | 'html'>> & {
    postAction?: string;
    [key: string]: unknown; // Allow dynamic properties like 'creator' for preview
  };

type ParsedMarkdownField = { text: MultilingualString; html: MultilingualString };
type ParsedTextField = MultilingualString;

const buildBlogPostSchema = (req: HandlerRequest, language: string, formKey: string) => {
  const renderLocale = typeof req.locale === 'string' ? req.locale : undefined;

  return z
    .object({
      _csrf: z.string().min(1, req.__('need _csrf')),
      'post-title': z
        .string()
        .trim()
        .min(1, req.__('need post-title'))
        .pipe(zodForms.createMultilingualTextField(language)),
      'post-text': z
        .string()
        .trim()
        .min(1, req.__('need post-text'))
        .pipe(zodForms.createMultilingualMarkdownField(language, renderLocale)),
      'post-language': z.string().trim().min(1, req.__('need post-language')),
      'post-action': z.string().trim().min(1, req.__('need post-action')),
      'rev-id': revIDField,
    })
    .strict();
};

type BlogPostFormSchemaOutput = z.infer<ReturnType<typeof buildBlogPostSchema>>;

const toBlogPostFormValues = (data: BlogPostFormSchemaOutput): BlogPostFormValues => {
  const postTitle = data['post-title'] as ParsedTextField;
  const postText = data['post-text'] as ParsedMarkdownField;

  return {
    title: postTitle,
    text: postText.text,
    html: postText.html,
    originalLanguage: data['post-language'],
    postAction: data['post-action'],
  };
};

const extractBlogPostFormValues = (
  req: HandlerRequest,
  language: string,
  postAction?: string
): BlogPostFormValues => {
  const renderLocale = typeof req.locale === 'string' ? req.locale : undefined;
  const parsedText = safeParseField<ParsedMarkdownField>(
    zodForms.createMultilingualMarkdownField(language, renderLocale),
    req.body?.['post-text']
  );

  return {
    title: safeParseField<ParsedTextField>(
      zodForms.createMultilingualTextField(language),
      req.body?.['post-title']
    ),
    text: parsedText?.text,
    html: parsedText?.html,
    originalLanguage:
      typeof req.body?.['post-language'] === 'string' ? req.body['post-language'] : undefined,
    postAction,
  };
};

// Values an edit in the given language may overwrite
const selectEditedPostValues = (post: BlogPostInstance, language: string) => [
  post.title?.[language],
  post.text?.[language],
];

class BlogPostProvider extends AbstractBREADProvider {
  protected declare language?: LocaleCodeWithUndetermined;
  protected declare utcISODate?: string;
  protected declare postID: string;
  protected isPreview = false;
  protected editing = false;
  // Revision the edit form is based on
  protected revID?: string;

  constructor(
    req: HandlerRequest,
    res: HandlerResponse,
    next: HandlerNext,
    options?: Record<string, unknown>
  ) {
    super(req, res, next, options);
    this.actions.browse.titleKey = 'team blog';
    this.actions.add.titleKey = 'new blog post';
    this.actions.edit.titleKey = 'edit blog post';
    this.actions.delete.titleKey = 'delete blog post';
    this.actions.add.loadData = this.loadData;
    this.actions.add.resourcePermissionCheck = this.userCanAdd;
    this.actions.browse.loadData = this.loadData;

    // All the below are variations of browsing a blog's feed
    this.actions.browseBefore = this.actions.browse;
    this.actions.browseAtom = this.actions.browse;
    this.actions.browseAtomDetectLanguage = this.actions.browse;

    // The base level class is checking the team permissions, but post-level
    // permissions, once created, are independent of team permissions, and
    // handled separately
    this.actions.edit.resourcePermissionCheck = undefined;
    this.actions.delete.resourcePermissionCheck = undefined;

    // Team lookup failures take precedence, post lookup failures handled below
    this.messageKeyPrefix = 'team';
  }

  override async browse_GET(team: TeamInstance): Promise<void> {
    if (this.action == 'browseAtomDetectLanguage')
      return this.res.redirect(`/team/${team.urlID}/blog/atom/${this.req.locale}`);

    if (this.language && !languages.isValid(this.language)) this.language = 'en';

    // Ensure that all i18n for feeds is done using the specified language
    if (this.language) i18n.setLocale(this.req, this.language);

    team.populateUserInfo(this.req.user);
    let offsetDate: Date | null = null;
    if (typeof this.utcISODate === 'string') {
      const parsedDate = new Date(this.utcISODate);
      offsetDate = Number.isNaN(parsedDate.valueOf()) ? null : parsedDate;
    }

    BlogPostModel.getMostRecentBlogPosts(team.id, {
      limit: 10,
      offsetDate,
    })
      .then(result => {
        const blogPosts = result.blogPosts;
        const nextOffsetDate = result.offsetDate;

        blogPosts.forEach(post => post.populateUserInfo(this.req.user));

        // For Atom feed -- most recently updated item among the selected posts
        const updatedDate = getLatestDate(blogPosts.map(post => post._revDate));

        let atomURLPrefix = `/team/${team.urlID}/blog/atom`;
        let atomURLTitleKey = 'atom feed of blog posts by team';
        let embeddedFeeds = feeds.getEmbeddedFeeds(this.req, {
          atomURLPrefix,
          atomURLTitleKey,
        });

        const currentLocale = typeof this.req.locale === 'string' ? this.req.locale : 'en';
        const resolvedTeamName = this.resolveMlString(currentLocale, team.name);
        const vars = {
          titleKey: this.currentAction.titleKey,
          titleParam: resolvedTeamName?.str ?? '',
          blogPosts,
          blogPostsUTCISODate: nextOffsetDate ? nextOffsetDate.toISOString() : undefined,
          team,
          teamURL: `/team/${team.urlID}`,
          embeddedFeeds,
          deferPageHeader: true, // link in title
        };

        if (this.action == 'browseAtom') {
          const feedLanguage = this.language ?? currentLocale;
          Object.assign(vars, {
            layout: 'layout-atom',
            language: feedLanguage,
            updatedDate,
            selfURL: resolveURL(config.qualifiedURL, `${atomURLPrefix}/${feedLanguage}`),
            htmlURL: resolveURL(config.qualifiedURL, `/team/${team.urlID}/blog`),
          });
          this.res.type('application/atom+xml');
          this.renderTemplate('blog-feed-atom', vars);
        } else {
          this.renderTemplate('team-blog', vars);
        }
      })
      .catch(this.next);
  }

  override async read_GET(team: TeamInstance): Promise<void> {
    BlogPostModel.getWithCreator(this.postID)
      .then(blogPost => {
        if (!blogPost) return this.handleMissingResource('post', this.postID);
        blogPost.populateUserInfo(this.req.user);

        let pageMessages = this.req.flash('pageMessages');
        const requestLanguage =
          typeof this.req.language === 'string'
            ? this.req.language
            : typeof this.req.locale === 'string'
              ? this.req.locale
              : (blogPost.originalLanguage ?? 'en');

        this.renderTemplate('blog-post', {
          team,
          blogPost,
          titleKey: 'blog post page title',
          titleParam: this.resolveMlString(requestLanguage, blogPost.title)?.str ?? '',
          teamURL: `/team/${team.urlID}`,
          deferPageHeader: true,
          pageMessages,
        });
      })
      .catch(this.getResourceErrorHandler('post', this.postID));
  }

  override add_GET(team: TeamInstance, formValues?: BlogPostFormValues): void {
    let pageErrors = this.req.flash('pageErrors');

    this.renderTemplate(
      'blog-post-form',
      {
        titleKey: this.currentAction.titleKey,
        pageErrors: !this.isPreview ? pageErrors : undefined,
        formValues,
        team,
        isPreview: this.isPreview,
        editing: this.editing,
        revID: this.revID,
        scripts: ['editor'],
      },
      {
        messages: frontendMessages.getEditorMessages(
          typeof this.req.locale === 'string' ? this.req.locale : 'en'
        ),
      }
    );
  }

  override async edit_GET(team: TeamInstance): Promise<void> {
    BlogPostModel.getWithCreator(this.postID)
      .then(blogPost => {
        if (!blogPost) return this.handleMissingResource('post', this.postID);
        if (!this.userCanEditPost(blogPost)) return false;

        this.editing = true;
        this.revID = blogPost._revID;
        this.add_GET(team, blogPost);
      })
      .catch(this.getResourceErrorHandler('post', this.postID));
  }

  override async edit_POST(team: TeamInstance): Promise<void> {
    BlogPostModel.getWithCreator(this.postID)
      .then(async blogPost => {
        if (!blogPost) return this.handleMissingResource('post', this.postID);
        if (!this.userCanEditPost(blogPost)) return false;

        this.editing = true;
        this.revID = getSubmittedRevID(this.req.body);

        const formKey = 'edit-post';
        const languageBodyValue = this.req.body?.['post-language'];
        const language =
          typeof languageBodyValue === 'string'
            ? languageBodyValue
            : (blogPost.originalLanguage ?? 'en');

        validateLanguage(this.req, language);

        const blogSchema = buildBlogPostSchema(this.req, language, formKey);
        const parseResult = blogSchema.safeParse(this.req.body);

        if (!parseResult.success) {
          flashZodIssues(this.req, parseResult.error.issues, issue =>
            formatZodIssueMessage(this.req, issue)
          );
          const fallbackValues = extractBlogPostFormValues(
            this.req,
            language,
            typeof this.req.body?.['post-action'] === 'string'
              ? this.req.body['post-action']
              : undefined
          );
          if (this.isPreview) {
            fallbackValues.creator = blogPost.creator;
            fallbackValues.createdOn = blogPost.createdOn;
          }
          return this.add_GET(team, fallbackValues);
        }

        const parsedValues = toBlogPostFormValues(parseResult.data);
        const { postAction, ...formValues } = parsedValues;

        if (postAction === 'preview') {
          // Pass along original authorship info for preview
          formValues.createdOn = blogPost.createdOn;
          formValues.creator = blogPost.creator;
          formValues.originalLanguage = blogPost.originalLanguage;
          this.isPreview = true;
        }

        if (this.isPreview || this.req.flashHas?.('pageErrors'))
          return this.add_GET(team, formValues);

        const conflict = await hasEditConflict(BlogPostModel, blogPost, this.revID, rev =>
          selectEditedPostValues(rev, language)
        );
        // Show the form again, based on the given current version of the post
        const showConflict = (current: BlogPostInstance) => {
          this.revID = current._revID;
          flashEditConflict(this.req, `/team/${team.urlID}/post/${current.id}`);
          this.res.status(409);
          this.add_GET(team, formValues);
        };
        if (conflict) return showConflict(blogPost);

        blogPost
          .newRevision(this.signedInUser, {
            tags: ['edit-via-form'],
          })
          .then(newRev => {
            (newRev.title ??= {})[language] = formValues.title?.[language] ?? '';
            (newRev.text ??= {})[language] = formValues.text?.[language] ?? '';
            (newRev.html ??= {})[language] = formValues.html?.[language] ?? '';
            newRev
              .save()
              .then(() => {
                this.req.app.locals.federation
                  ?.blogPostEdited(blogPost.id)
                  .catch(error => debug.error('Could not federate edited blog post', error));
                this.req.flash('pageMessages', this.req.__('edit saved'));
                this.res.redirect(`/team/${team.urlID}/post/${newRev.id}`);
              })
              .catch(error => {
                // Another save landed between the conflict check and this one
                if (error instanceof RevisionConflictError)
                  return BlogPostModel.get(blogPost.id).then(showConflict, this.next);
                return this.getResourceErrorHandler('post', this.postID)(error);
              });
          })
          .catch(this.next);
      })
      .catch(this.getResourceErrorHandler('post', this.postID));
  }

  override add_POST(team: TeamInstance): void {
    const postAction = this.req.body?.['post-action'];
    this.isPreview = postAction === 'preview';
    const formKey = 'new-post';
    const languageBodyValue = this.req.body?.['post-language'];
    const language = typeof languageBodyValue === 'string' ? languageBodyValue : 'en';

    validateLanguage(this.req, language);

    const blogSchema = buildBlogPostSchema(this.req, language, formKey);
    const parseResult = blogSchema.safeParse(this.req.body);

    if (!parseResult.success) {
      flashZodIssues(this.req, parseResult.error.issues, issue =>
        formatZodIssueMessage(this.req, issue)
      );
      const fallbackValues = extractBlogPostFormValues(
        this.req,
        language,
        typeof postAction === 'string' ? postAction : undefined
      );
      if (this.isPreview) {
        fallbackValues.creator = this.req.user;
        fallbackValues.createdOn = new Date();
      }
      return this.add_GET(team, fallbackValues);
    }

    const parsedValues = toBlogPostFormValues(parseResult.data);
    this.isPreview = parsedValues.postAction === 'preview';
    const { postAction: _postAction, ...postObj } = parsedValues;

    if (typeof this.req.user?.id === 'string') postObj.createdBy = this.req.user.id;
    postObj.createdOn = new Date();
    postObj.creator = this.req.user;
    postObj.teamID = team.id;

    // We're previewing or have basic problems with the submission -- back to form
    if (this.isPreview || this.req.flashHas?.('pageErrors')) return this.add_GET(team, postObj);

    BlogPostModel.createFirstRevision(this.signedInUser, {
      tags: ['create-via-form'],
      date: postObj.createdOn,
    })
      .then(rev => {
        Object.assign(rev, postObj);
        rev
          .save()
          .then(savedRev => {
            this.req.app.locals.federation
              ?.blogPostCreated(savedRev.id)
              .catch(error => debug.error('Could not federate new blog post', error));
            this.res.redirect(`/team/${team.urlID}/post/${savedRev.id}`);
          })
          .catch(this.next);
      })
      .catch(this.next); // Problem getting revision metadata
  }

  override async delete_GET(team: TeamInstance): Promise<void> {
    BlogPostModel.getWithCreator(this.postID)
      .then(blogPost => {
        if (!blogPost) return this.handleMissingResource('post', this.postID);
        if (!this.userCanDeletePost(blogPost)) return false;

        this.renderTemplate('delete-blog-post', {
          team,
          blogPost,
        });
      })
      .catch(this.getResourceErrorHandler('post', this.postID).bind(this));
  }

  override async delete_POST(): Promise<void> {
    BlogPostModel.getWithCreator(this.postID)
      .then(blogPost => {
        if (!blogPost) return this.handleMissingResource('post', this.postID);
        if (!this.userCanDeletePost(blogPost)) return false;

        blogPost
          .deleteAllRevisions(this.req.user, {
            tags: ['delete-via-form'],
          })
          .then(() => {
            this.req.app.locals.federation
              ?.blogPostDeleted(blogPost.id)
              .catch(error => debug.error('Could not federate blog post deletion', error));
            this.renderTemplate('post-deleted', {
              titleKey: 'blog post deleted',
            });
          })
          .catch(this.next);
      })
      .catch(this.getResourceErrorHandler('post', this.postID).bind(this));
  }

  userCanAdd(team: TeamInstance): boolean {
    team.populateUserInfo(this.req.user);
    if (!team.userCanBlog) {
      this.renderPermissionError({
        titleKey: this.currentAction.titleKey,
      });
      return false;
    }
    return true;
  }

  userCanEditPost(post: BlogPostInstance): boolean {
    post.populateUserInfo(this.req.user);
    if (!post.userCanEdit) {
      this.renderPermissionError({
        titleKey: this.currentAction.titleKey,
      });
      return false;
    }
    return true;
  }

  userCanDeletePost(post: BlogPostInstance): boolean {
    post.populateUserInfo(this.req.user);
    if (!post.userCanDelete) {
      this.renderPermissionError({
        titleKey: this.currentAction.titleKey,
      });
      return false;
    }
    return true;
  }

  override loadData(): Promise<TeamInstance> {
    if (!this.id) {
      throw new Error('Team identifier is required to load blog posts.');
    }
    return slugs.resolveAndLoadTeam(this.req, this.res, this.id) as Promise<TeamInstance>;
  }
}

export default BlogPostProvider;
