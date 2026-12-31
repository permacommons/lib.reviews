import { defineModel, defineStaticMethods } from 'rev-dal/lib/create-model';
import { ConstraintError } from 'rev-dal/lib/errors';
import { deriveHandle } from '../util/federation/handles.ts';
import federationActorManifest, {
  type ActorKind,
  type FederationActorModel,
  type FederationActorStaticMethods,
  type StoredKeyPairs,
} from './manifests/federation-actor.ts';

const MAX_HANDLE_ATTEMPTS = 100;
const HANDLE_CONSTRAINT = 'idx_federation_actors_handle';

const federationActorStaticMethods = defineStaticMethods(federationActorManifest, {
  /**
   * Look up the account of a user or team, whether or not it is enabled.
   *
   * @param id - ID of the user or team
   * @returns The account, or null if there has never been one
   */
  async find(id: string) {
    return this.filterWhere({ id }).first();
  },

  /**
   * Look up an account by its fediverse username, ignoring case.
   *
   * @param handle - Username without the domain
   * @returns The account, or null if there is none
   */
  async findByHandle(handle: string) {
    return this.filterWhere({ lowerCaseHandle: handle.toLowerCase() }).first();
  },

  /**
   * Select the accounts that can currently be followed.
   *
   * @param ids - IDs of users or teams
   * @returns Enabled accounts among them
   */
  async findEnabled(ids: string[]) {
    if (!ids.length) return [];
    return this.filterWhere({ enabled: true }).whereIn('id', ids, { cast: 'uuid[]' }).run();
  },

  /**
   * Load the signing keys of an account, which other queries leave out.
   *
   * @param id - ID of the user or team
   * @returns Key pairs, starting with the RSA keys that all servers support
   */
  async getKeyPairs(id: string) {
    const actor = await this.filterWhere({ id }).includeSensitive('keyPairs').first();
    return [actor?.keyPairs.rsa, actor?.keyPairs.ed25519].filter(pair => pair !== undefined);
  },

  /**
   * Create an account, numbering its handle if the plain form is taken. Does
   * nothing if the user or team already has an account.
   *
   * @param id - ID of the user or team
   * @param kind - Type of account
   * @param name - Display name of the user, or slug of the team
   * @param keyPairs - Signing keys
   */
  async createWithHandle(id: string, kind: ActorKind, name: string, keyPairs: StoredKeyPairs) {
    const base = deriveHandle(kind, name, id);
    for (let attempt = 1; attempt <= MAX_HANDLE_ATTEMPTS; attempt++) {
      const handle = attempt === 1 ? base : `${base}-${attempt}`;
      try {
        await this.insertIfAbsent({ id, kind, handle, keyPairs }, { conflictFields: ['id'] });
        return;
      } catch (error) {
        if (!(error instanceof ConstraintError) || error.constraint !== HANDLE_CONSTRAINT)
          throw error;
      }
    }
    throw new Error(`Could not find an available handle for ${kind} ${id}.`);
  },

  /**
   * Enable an account that has been disabled, keeping its handle and keys.
   *
   * @param id - ID of the user or team
   * @returns Whether there was a disabled account to enable
   */
  async reenable(id: string) {
    const { rowCount } = await this.filterWhere({ id, enabled: false }).update({
      enabled: true,
      enabledAt: new Date(),
    });
    return rowCount > 0;
  },

  /**
   * Disable an account, keeping its handle and keys.
   *
   * @param id - ID of the user or team
   */
  async disable(id: string) {
    await this.filterWhere({ id }).update({ enabled: false });
  },
}) satisfies FederationActorStaticMethods;

const FederationActor = defineModel(federationActorManifest, {
  staticMethods: federationActorStaticMethods,
}) as FederationActorModel;

export type {
  ActorKind,
  FederationActorInstance,
  FederationActorModel,
  StoredKeyPair,
  StoredKeyPairs,
} from './manifests/federation-actor.ts';

export default FederationActor;
