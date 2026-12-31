import express from 'express';
import mlString, { type MultilingualString } from 'rev-dal/lib/ml-string';
import type {
  BoundRenderFunction,
  BoundTemplateRenderer,
  HandlerNext,
  HandlerRequest,
  HandlerResponse,
} from '../../types/http/handlers.ts';
// Internal dependencies
import render from '../helpers/render.ts';
import getResourceErrorHandler from './resource-error-handler.ts';

const router = express.Router();

type ProviderRequest = HandlerRequest;
type ProviderResponse = HandlerResponse;

type PreFlightCheck = (this: AbstractBREADProvider) => boolean;
// `loadData` determines the type of `data`, which differs between actions. Method
// syntax lets handlers in the shared action table declare the type they expect.
type ActionHandler<T = unknown> = {
  method(this: AbstractBREADProvider, data?: T): unknown;
}['method'];
type LoadDataHandler<T = unknown> = (this: AbstractBREADProvider) => Promise<T>;

type PermissionCheck<T = unknown> = {
  method(this: AbstractBREADProvider, data: T): boolean;
}['method'];

type ActionMethod = 'GET' | 'POST';

interface BreadAction<T = unknown> {
  GET?: ActionHandler<T>;
  POST?: ActionHandler<T>;
  preFlightChecks: PreFlightCheck[];
  loadData?: LoadDataHandler<T>;
  resourcePermissionCheck?: PermissionCheck<T>;
  titleKey?: string;
}

type DefaultActionName = 'browse' | 'read' | 'edit' | 'add' | 'delete';

interface BakeRouteDefinition {
  path: string;
  methods: ActionMethod[];
}

/** Resource whose permission flags reflect the current user. */
interface PermissionCheckedResource {
  populateUserInfo?(user: ProviderRequest['user']): void;
  userCanEdit?: unknown;
  userCanDelete?: unknown;
}

interface BakeRouteMap {
  [action: string]: BakeRouteDefinition;
}

interface ProviderOptions {
  action?: string;
  method?: ActionMethod;
  id?: string;
  [key: string]: unknown;
}

/**
 * This is a generic class to provide middleware for Browse/Read/Edit/Add/Delete
 * operations and forms. It comes with some baked-in pre-flight checks but needs
 * to be extended to do useful work. All default actions except reads require
 * being logged in.
 *
 * Use the bakery method to create standard BREAD routes. :)
 */
class AbstractBREADProvider {
  protected readonly req: ProviderRequest;
  protected readonly res: ProviderResponse;
  protected readonly next: HandlerNext;
  protected readonly actions: Record<string, BreadAction> & Record<DefaultActionName, BreadAction>;
  protected messageKeyPrefix: string;
  protected action: string;
  protected method: ActionMethod;
  protected id?: string;
  [key: string]: unknown;

  protected renderTemplate: BoundTemplateRenderer;
  protected renderResourceError: BoundRenderFunction;
  protected renderPermissionError: BoundRenderFunction;
  protected renderSigninRequired: BoundRenderFunction;
  protected getResourceErrorHandler: (
    messageKeyPrefix: string,
    bodyParam: string
  ) => (error: unknown) => void;

  /**
   * @param req
   *  Express request
   * @param res
   *  Express response
   * @param next
   *  Express callback to move on to next middleware
   * @param options
   *  What kind of route to create
   * @param options.action='add'
   *  one of 'browse', 'read' (view), 'add' (create), 'edit', 'delete'
   * @param options.method='GET'
   *  what HTTP method this route responds to
   * @param options.id
   *  if required, what object ID to look up
   * @param options.someOtherID
   *  will also be assigned to `this`
   */
  constructor(
    req: ProviderRequest,
    res: ProviderResponse,
    next: HandlerNext,
    options: ProviderOptions = {}
  ) {
    if (new.target === AbstractBREADProvider)
      throw new TypeError(
        'AbstractBREADProvider is an abstract class, please instantiate a derived class.'
      );

    if (!req || !res || !next)
      throw new Error('Form needs at least req, res, and next functions from middleware.');

    this.actions = {
      browse: {
        // Function to call for GET requests
        GET: this.browse_GET,
        // Checks to perform before either of above functions are called.
        // If checks fail, they are not called (checks have to handle
        // the request).
        preFlightChecks: [],
        // Title for all "browse" actions
        titleKey: undefined,
      },
      read: {
        GET: this.read_GET,
        preFlightChecks: [],
        // Function to call to load data and pass it to GET/POST function.
        // This must perform exclusion of deleted or stale revisions.
        loadData: this.loadData,
        titleKey: undefined,
      },
      add: {
        GET: this.add_GET,
        // Function to call for POST requests
        POST: this.add_POST,
        preFlightChecks: [this.userIsSignedIn],
        titleKey: undefined,
      },
      edit: {
        GET: this.edit_GET,
        POST: this.edit_POST,
        preFlightChecks: [this.userIsSignedIn],
        // Function to call to load data and pass it to GET/POST function
        loadData: this.loadData,
        // Function to call to validate that user can perform this action,
        // once we have a resource to check against.
        resourcePermissionCheck: this.userCanEdit,
        titleKey: undefined,
      },
      delete: {
        GET: this.delete_GET,
        POST: this.delete_POST,
        preFlightChecks: [this.userIsSignedIn],
        loadData: this.loadData,
        resourcePermissionCheck: this.userCanDelete,
        titleKey: undefined,
      },
    };

    // Middleware functions
    this.req = req;
    this.res = res;
    this.next = next;

    // This is used for "not found" messages that must be in the format
    // "x not found" (for the body) and "x not found title" (for the title)
    this.messageKeyPrefix = '';

    // Defaults
    const resolvedOptions: ProviderOptions = Object.assign(
      {
        action: 'add',
        method: 'GET',
        id: undefined, // only for edit/delete operations
      },
      options
    );

    Object.assign(this, resolvedOptions);

    this.action = String(resolvedOptions.action ?? 'add');
    this.method = resolvedOptions.method ?? 'GET';
    this.id = resolvedOptions.id === undefined ? undefined : String(resolvedOptions.id);

    // Shortcuts to common helpers, which also lets us override these with
    // custom methods if appropriate
    this.renderTemplate = render.template.bind(render, this.req, this.res) as BoundTemplateRenderer;
    this.renderResourceError = render.resourceError.bind(
      render,
      this.req,
      this.res
    ) as BoundRenderFunction;
    this.renderPermissionError = render.permissionError.bind(
      render,
      this.req,
      this.res
    ) as BoundRenderFunction;
    this.renderSigninRequired = render.signinRequired.bind(
      render,
      this.req,
      this.res
    ) as BoundRenderFunction;
    this.getResourceErrorHandler = getResourceErrorHandler.bind(
      getResourceErrorHandler,
      this.req,
      this.res,
      this.next
    );
  }

  protected handleMissingResource(
    resourceKeyPrefix: string,
    resourceID?: string,
    message?: string
  ): void {
    const resolvedID = resourceID ?? '';
    const errorMessage =
      message ??
      (resolvedID
        ? `${resourceKeyPrefix} ${resolvedID} not found`
        : `${resourceKeyPrefix} not found`);
    const notFoundError = new Error(errorMessage);
    notFoundError.name = 'DocumentNotFound';
    this.getResourceErrorHandler(resourceKeyPrefix, resolvedID)(notFoundError);
  }

  protected normalizeMlString(value: unknown): MultilingualString | undefined {
    if (!value || typeof value !== 'object') {
      return undefined;
    }

    const normalized: MultilingualString = {};
    for (const [language, languageValue] of Object.entries(value as Record<string, unknown>)) {
      if (typeof languageValue === 'string') {
        normalized[language] = languageValue;
      }
    }

    return Object.keys(normalized).length ? normalized : undefined;
  }

  protected ensureMlString(value: unknown): MultilingualString {
    return this.normalizeMlString(value) ?? {};
  }

  protected resolveMlString(
    language: string,
    value: MultilingualString | unknown
  ): ReturnType<typeof mlString.resolve> | undefined {
    const normalized = this.normalizeMlString(value);
    return normalized ? mlString.resolve(language, normalized) : undefined;
  }

  execute(): void {
    const actionDef = this.currentAction;
    const handler = actionDef[this.method];

    if (typeof handler !== 'function') throw new Error('No defined handler for this method.');

    // Perform pre-flight checks (e.g., permission checks). Pre-flight checks
    // are responsible for rendering failure/result messages, so no
    // additional rendering will take place if any checks fail.
    let mayProceed = true;

    for (const check of actionDef.preFlightChecks) {
      const result = Reflect.apply(check, this, []);
      if (!result) {
        mayProceed = false;
        break; // First check to fail will be responsible for rendering error
      }
    }

    if (!mayProceed) return;

    if (!actionDef.loadData)
      Reflect.apply(handler, this, []); // Call appropriate handler
    else {
      // Asynchronously load data and show 404 if not found
      Reflect.apply(actionDef.loadData, this, [])
        .then(data => {
          // If we have a permission check, only proceeds if it succeeds.
          // If we don't have a permission check, proceed.
          if (
            !actionDef.resourcePermissionCheck ||
            Reflect.apply(actionDef.resourcePermissionCheck, this, [data])
          )
            Reflect.apply(handler, this, [data]);
        })
        .catch(this.getResourceErrorHandler(this.messageKeyPrefix, this.id ? String(this.id) : ''));
    }
  }

  browse_GET(_data?: unknown): void | Promise<void> {
    throw new Error('browse_GET must be implemented by subclasses.');
  }

  read_GET(_data?: unknown): void | Promise<void> {
    throw new Error('read_GET must be implemented by subclasses.');
  }

  add_GET(_formValues?: unknown, _data?: unknown): void | Promise<void> {
    throw new Error('add_GET must be implemented by subclasses.');
  }

  add_POST(_data?: unknown): void | Promise<void> {
    throw new Error('add_POST must be implemented by subclasses.');
  }

  edit_GET(_data?: unknown): void | Promise<void> {
    throw new Error('edit_GET must be implemented by subclasses.');
  }

  edit_POST(_data?: unknown): void | Promise<void> {
    throw new Error('edit_POST must be implemented by subclasses.');
  }

  delete_GET(_data?: unknown): void | Promise<void> {
    throw new Error('delete_GET must be implemented by subclasses.');
  }

  delete_POST(_data?: unknown): void | Promise<void> {
    throw new Error('delete_POST must be implemented by subclasses.');
  }

  loadData(): Promise<unknown> {
    return Promise.reject(new Error('loadData must be implemented by subclasses.'));
  }

  /**
   * User making the request, for handlers that only run after the
   * `userIsSignedIn` check has passed.
   */
  protected get signedInUser(): Express.User {
    if (!this.req.user) throw new Error('This action requires a signed-in user.');
    return this.req.user;
  }

  /** ID or slug from the URL, for handlers whose route includes one. */
  protected get requiredID(): string {
    if (!this.id) throw new Error('This action requires a resource identifier.');
    return this.id;
  }

  /** Definition of the given action. */
  protected getAction(name: string): BreadAction {
    const action = Object.hasOwn(this.actions, name) ? this.actions[name] : undefined;
    if (!action) throw new Error('Did not recognize form action: ' + name);
    return action;
  }

  /** Definition of the action this provider was created for. */
  protected get currentAction(): BreadAction {
    return this.getAction(this.action);
  }

  userIsSignedIn(): boolean {
    if (!this.req.user) {
      this.renderSigninRequired({
        titleKey: this.currentAction.titleKey,
      });
      return false;
    } else return true;
  }

  userIsTrusted(): boolean {
    if (!this.req.user || !this.req.user.isTrusted) {
      this.renderPermissionError({
        titleKey: this.currentAction.titleKey,
        detailsKey: 'must be trusted',
      });
      return false;
    } else return true;
  }

  userCan(action: string, data: PermissionCheckedResource): boolean {
    if (typeof data.populateUserInfo === 'function') data.populateUserInfo(this.req.user);
    if (action === 'edit' && data.userCanEdit) return true;
    else if (action === 'delete' && data.userCanDelete) return true;
    else {
      this.renderPermissionError({
        titleKey: this.currentAction.titleKey,
      });
      return false;
    }
  }

  userCanEdit(data: PermissionCheckedResource): boolean {
    return this.userCan('edit', data);
  }

  userCanDelete(data: PermissionCheckedResource): boolean {
    return this.userCan('delete', data);
  }

  // Adds a pre-flight check to all actions in provided array.
  // If not defined, adds to all actions
  addPreFlightCheck(actions: string[] | undefined, check: PreFlightCheck): void {
    const targetActions = actions ?? Object.keys(this.actions);

    for (const action of targetActions) this.getAction(action).preFlightChecks.push(check);
  }

  static getDefaultRoutes(resource: string): BakeRouteMap {
    // The default does not (yet) include a browse route.
    // The code below parses the IDs in the route, so be careful adding
    // non-standard patterns.
    return {
      add: {
        path: `/new/${resource}`,
        methods: ['GET', 'POST'],
      },
      read: {
        path: `/${resource}/:id`,
        methods: ['GET'],
      },
      edit: {
        path: `/${resource}/:id/edit`,
        methods: ['GET', 'POST'],
      },
      delete: {
        path: `/${resource}/:id/delete`,
        methods: ['GET', 'POST'],
      },
    };
  }

  // This registers default routes that are common for editable resources,
  // following a standard pattern.
  //
  // resource -- the identifier used in URLs for the resource
  //  that is being configured.
  //
  // routes (optional) -- actions and associated Express routes that we want to
  //   set up. POST routes will only be created for add/edit/delete actions.
  static bakeRoutes(
    this: typeof AbstractBREADProvider,
    resource: string | null,
    routes?: BakeRouteMap
  ) {
    const Provider = this as typeof AbstractBREADProvider &
      (new (
        req: ProviderRequest,
        res: ProviderResponse,
        next: HandlerNext,
        options?: ProviderOptions
      ) => AbstractBREADProvider);

    if (!routes && !resource) throw new Error('Need either a resource name or a route map.');

    const resolvedRoutes = routes ?? this.getDefaultRoutes(String(resource));

    function bakeRoute(action: string, method: ActionMethod, idArray: string[]) {
      return (req: ProviderRequest, res: ProviderResponse, next: HandlerNext) => {
        const options: ProviderOptions = {
          action,
          method,
        };

        // We always initialize each provider with the provided IDs,
        // ready for use as object properties.
        idArray.forEach(id => (options[id] = req.params[id]));

        const provider = new Provider(req, res, next, options);

        provider.execute();
      };
    }

    for (const [action, route] of Object.entries(resolvedRoutes)) {
      // Extract variable placeholders
      const idMatches = route.path.match(/\/(:(.*?))(\/|$)/g);
      // Extract variable names
      const idArray = idMatches ? idMatches.map(id => id.match(/\w+/)?.[0] ?? '') : [];

      // Register router function for each specified method (GET, POST, etc.).
      // The router methods like router.get() are lower case.
      for (const method of route.methods)
        router[method === 'GET' ? 'get' : 'post'](route.path, bakeRoute(action, method, idArray));
    }

    return router;
  }
}

export default AbstractBREADProvider;
