import type DALFixtureAVA from '../fixtures/dal-fixture-ava.ts';

export interface EnsureUserSeed {
  id: string;
  displayName: string;
  canonicalName: string;
  email: string;
}

type MinimalDALFixture = Pick<DALFixtureAVA, 'getTableName' | 'query'>;

/**
 * Insert a user with the given ID directly into the database, unless it exists.
 */
export async function ensureUserExists(
  dal: MinimalDALFixture,
  id: string,
  name = 'Test User'
): Promise<EnsureUserSeed> {
  const usersTable = dal.getTableName('users');
  const displayName = name;
  const canonicalName = name.toUpperCase();
  const email = `${id}@example.com`;
  await dal.query(
    `INSERT INTO ${usersTable} (id, display_name, canonical_name, email)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO NOTHING`,
    [id, displayName, canonicalName, email]
  );
  return { id, displayName, canonicalName, email };
}
