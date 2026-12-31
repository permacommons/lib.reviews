import FederationActor, { type ActorKind } from '../../models/federation-actor.ts';
import type { HandlerRequest } from '../../types/http/handlers.ts';

/** Data for the `federation` partial shown on user and team pages. */
export interface FederationInfo {
  /** Fediverse address, if the user or team can be followed */
  address?: string;
  canManage: boolean;
  formAction: string;
  isTeam: boolean;
}

/**
 * Look up how a user or team can be followed on the fediverse.
 *
 * @param req - Current request
 * @param kind - Type of account
 * @param id - ID of the user or team
 * @param urlID - Last part of the URL of its page
 * @param canManage - Whether the viewer may change the setting
 * @returns Template data, or undefined if there is nothing to show
 */
export async function getFederationInfo(
  req: HandlerRequest,
  kind: ActorKind,
  id: string,
  urlID: string,
  canManage: boolean
): Promise<FederationInfo | undefined> {
  const service = req.app.locals.federation;
  if (!service) return undefined;
  const actor = await FederationActor.find(id);
  if (!actor?.enabled && !canManage) return undefined;
  return {
    address: actor?.enabled ? service.getAddress(actor.handle) : undefined,
    canManage,
    formAction: `/${kind}/${urlID}/federation`,
    isTeam: kind === 'team',
  };
}
