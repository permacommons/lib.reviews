import { MemoryKvStore } from '@fedify/fedify';
import { PostgresKvStore, PostgresMessageQueue } from '@fedify/postgres';
import config from 'config';
import type { DataAccessLayer } from 'rev-dal/lib/model-types';
import debug from '../debug.ts';
import FederationService from './service.ts';

const MAX_DB_CONNECTIONS = 5;

/**
 * Create the federation service according to the site configuration.
 *
 * @param dal - Connected data access layer
 * @returns The service, or undefined if federation is disabled
 */
export async function setupFederation(
  dal: DataAccessLayer
): Promise<FederationService | undefined> {
  const settings = config.federation;
  if (!settings?.enabled) return undefined;

  const siteURL = config.qualifiedURL;
  if (settings.inMemory) return new FederationService({ dal, siteURL, kv: new MemoryKvStore() });

  const { default: postgres } = await import('postgres');
  const { host, port, database, user, password } = config.postgres;
  const sql = postgres({
    host,
    port,
    database,
    username: user,
    password,
    max: MAX_DB_CONNECTIONS,
    onnotice: notice => debug.db('Federation database notice:', notice.message),
  });
  const service = new FederationService({
    dal,
    siteURL,
    kv: new PostgresKvStore(sql),
    queue: new PostgresMessageQueue(sql),
  });
  service.startQueue();
  return service;
}
