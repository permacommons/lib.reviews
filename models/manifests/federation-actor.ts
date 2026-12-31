import dal from 'rev-dal';
import type { ManifestBundle, ManifestInstance } from 'rev-dal/lib/create-model';
import type { ModelManifest } from 'rev-dal/lib/model-manifest';
import type { ObjectType } from 'rev-dal/lib/type';

const { types } = dal;

const actorKinds = ['user', 'team'] as const;

export type ActorKind = (typeof actorKinds)[number];

export interface StoredKeyPair {
  publicKey: JsonWebKey;
  privateKey: JsonWebKey;
}

/** Signing keys, as JSON Web Keys, by algorithm */
export type StoredKeyPairs = Record<'rsa' | 'ed25519', StoredKeyPair>;

const federationActorManifest = {
  tableName: 'federation_actors',
  hasRevisions: false as const,
  schema: {
    // ID of the user or team
    id: types.string().uuid(4).required(true),
    kind: types.string().enum(actorKinds).required(true),
    handle: types.string().max(64).required(true),
    enabled: types.boolean().notNull().default(true),
    enabledAt: types
      .date()
      .notNull()
      .default(() => new Date()),
    keyPairs: (types.object() as ObjectType<unknown> as ObjectType<StoredKeyPair>)
      .required(true)
      .sensitive(),
  },
  expressions: {
    lowerCaseHandle: types.expression<string>(({ sql, col }) => sql`lower(${col('handle')})`),
  },
  camelToSnake: {
    enabledAt: 'enabled_at',
    keyPairs: 'key_pairs',
  },
} as const satisfies ModelManifest;

export type FederationActorInstance = ManifestInstance<
  typeof federationActorManifest,
  Record<never, never>
>;

type FederationActorStaticMethodsMap = {
  find(id: string): Promise<FederationActorInstance | null>;
  findByHandle(handle: string): Promise<FederationActorInstance | null>;
  findEnabled(ids: string[]): Promise<FederationActorInstance[]>;
  getKeyPairs(id: string): Promise<StoredKeyPair[]>;
  createWithHandle(
    id: string,
    kind: ActorKind,
    name: string,
    keyPairs: StoredKeyPairs
  ): Promise<void>;
  reenable(id: string): Promise<boolean>;
  disable(id: string): Promise<void>;
};

type FederationActorTypes = ManifestBundle<
  typeof federationActorManifest,
  Record<never, never>,
  FederationActorStaticMethodsMap,
  Record<never, never>
>;

export type FederationActorStaticMethods = FederationActorTypes['StaticMethods'];
export type FederationActorModel = FederationActorTypes['Model'];

export default federationActorManifest;
