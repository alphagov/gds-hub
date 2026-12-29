import { getTableName } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { Database } from "./client.js";
import {
  auditLog,
  businessUnitProductTeamServices,
  businessUnits,
  capabilities,
  capabilityTools,
  contentSyncRuns,
  contentSyncSeenJtis,
  contracts,
  instanceCapabilities,
  instances,
  ownershipLevels,
  pages,
  productTeamServiceInstances,
  productTeamServices,
  redirects,
  supplierTools,
  suppliers,
  tools,
  users,
  vendors,
} from "./schema/index.js";

/** Every table the app's migrations create. A test checks this against the database. */
export const APP_TABLES: readonly PgTable[] = [
  vendors,
  suppliers,
  tools,
  supplierTools,
  contracts,
  ownershipLevels,
  instances,
  capabilities,
  capabilityTools,
  productTeamServices,
  productTeamServiceInstances,
  instanceCapabilities,
  businessUnits,
  businessUnitProductTeamServices,
  pages,
  redirects,
  users,
  auditLog,
];

/**
 * Tables that record what the content sync did, rather than content. They
 * aren't audited and aren't in APP_TABLES, so the seed and db:reset don't
 * treat their rows as data.
 */
export const OPERATIONAL_TABLES: readonly PgTable[] = [contentSyncRuns, contentSyncSeenJtis];

/** Views the app's migrations create (drizzle/0001_search.sql). */
export const APP_VIEW_NAMES: readonly string[] = ["search_index"];

/** Tables and views the app's migrations create, by name. */
export const APP_RELATION_NAMES: ReadonlySet<string> = new Set([
  ...APP_TABLES.map((table) => getTableName(table)),
  ...OPERATIONAL_TABLES.map((table) => getTableName(table)),
  ...APP_VIEW_NAMES,
]);

/**
 * The name of the first app table that has any rows, or undefined if they are
 * all empty. Give `existing` to check only the tables a database has, such as
 * one migrated before a newer table was added.
 */
export async function firstNonEmptyTable(
  db: Pick<Database, "$count">,
  existing?: ReadonlySet<string>,
): Promise<string | undefined> {
  for (const table of APP_TABLES) {
    if (existing !== undefined && !existing.has(getTableName(table))) continue;
    if ((await db.$count(table)) > 0) return getTableName(table);
  }
  return undefined;
}
