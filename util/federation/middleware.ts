import { integrateFederation } from '@fedify/express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type FederationService from './service.ts';

const FEDERATION_PATHS = /^\/(ap\/|\.well-known\/webfinger$)/;

/**
 * Serve ActivityPub requests. This needs to run before any middleware that
 * consumes the request body, which is needed to verify signatures.
 *
 * @param service - Federation service
 * @param siteURL - Public URL of the site
 * @returns Middleware that passes on all other requests
 */
export function createFederationMiddleware(
  service: FederationService,
  siteURL: string
): RequestHandler {
  const handle = integrateFederation(service.federation, () => undefined);
  const { protocol, host } = new URL(siteURL);

  return (req: Request, res: Response, next: NextFunction) => {
    if (!FEDERATION_PATHS.test(req.path)) return next();

    // Signatures cover the public URL, which differs from the one seen here behind a proxy
    Object.defineProperties(req, {
      protocol: { value: protocol.slice(0, -1), configurable: true },
      host: { value: host, configurable: true },
    });
    handle(req, res, (error?: unknown) => {
      Reflect.deleteProperty(req, 'protocol');
      Reflect.deleteProperty(req, 'host');
      next(error);
    });
  };
}
