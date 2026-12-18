import { connect, type ConnectOptions, type Database } from "../db/client.js";
import {
  businessUnitProductTeamServices,
  businessUnits,
  capabilities,
  capabilityTools,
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
  vendors,
} from "../db/schema/index.js";
import { createAuditLogRepository, type AuditLogRepository } from "./audit-log-repository.js";
import {
  createCatalogueReadRepository,
  type CatalogueReadRepository,
} from "./catalogue-read-repository.js";
import {
  createContentSyncRepository,
  type ContentSyncRepository,
} from "./content-sync-repository.js";
import {
  createContentReadRepository,
  type ContentReadRepository,
} from "./content-read-repository.js";
import { runInTransaction, type Executor } from "./executor.js";
import { createMigrationRepository, type MigrationRepository } from "./migration-repository.js";
import { createRedirectLookup, type RedirectLookup } from "./redirect-lookup-repository.js";
import { createRepository, type Repository } from "./repository.js";
import { createSearchRepository, type SearchRepository } from "./search-repository.js";
import { createUserRepository, type UserRepository } from "./user-repository.js";

export type { ConnectOptions } from "../db/client.js";
export { withDatabaseAuth } from "../db/iam-auth.js";
// The check db:reset and db:seed make before changing data, for the data
// migration's own check of which database it writes to.
export { UnsafeDatabaseOperationError, assertLocalDatabase } from "../db/local-database.js";
export type { EntityType } from "../db/entity-types.js";
export type {
  AuditAction,
  AuditEntry,
  AuditLogRepository,
  SluggedEntityType,
} from "./audit-log-repository.js";
export type { CatalogueReadRepository } from "./catalogue-read-repository.js";
export type { ContentReadRepository } from "./content-read-repository.js";
export type {
  ContentSyncRepository,
  ContentSyncRunOutcome,
  ContentSyncRunRecord,
  ContentSyncRunStatus,
  NewContentSyncRun,
} from "./content-sync-repository.js";
export {
  RepositoryError,
  type RepositoryErrorKind,
  type RepositoryOperation,
  type RepositorySubject,
} from "./errors.js";
export type { Executor } from "./executor.js";
export {
  MIGRATION_ENTITY_TYPES,
  lastActorKey,
  type MigrationEntityType,
  type MigrationRepository,
  type MigrationSnapshot,
} from "./migration-repository.js";
export type { RedirectLookup } from "./redirect-lookup-repository.js";
export {
  LINKABLE_PAGE_TYPES,
  MATCH_END,
  MATCH_START,
  plainWords,
  type SearchableEntityType,
  type SearchHit,
  type SearchPage,
  type SearchFilters,
  type SearchFilterName,
  byFilter,
  SEARCH_FILTER_NAMES,
  type FacetCount,
  type SearchRepository,
} from "./search-repository.js";
export {
  USER_ROLES,
  type UserRecord,
  type UserRepository,
  type UserRole,
} from "./user-repository.js";
export type * from "./read-models.js";
export {
  createRepository,
  type AuditedTable,
  type BaseRepository,
  type EntityTypeOfTable,
  type ListOptions,
  type NewRecord,
  type RecordChanges,
  type RecordOf,
  type Repository,
  type RepositoryFactory,
  type SlugLookup,
  type UpdateResult,
  type WriteOptions,
} from "./repository.js";

/** The table repositories and the audit log, bound to the pool or to one transaction. */
export interface TransactionRepositories {
  readonly vendors: Repository<typeof vendors>;
  readonly suppliers: Repository<typeof suppliers>;
  readonly tools: Repository<typeof tools>;
  readonly supplierTools: Repository<typeof supplierTools>;
  readonly contracts: Repository<typeof contracts>;
  readonly ownershipLevels: Repository<typeof ownershipLevels>;
  readonly instances: Repository<typeof instances>;
  readonly capabilities: Repository<typeof capabilities>;
  readonly capabilityTools: Repository<typeof capabilityTools>;
  readonly productTeamServices: Repository<typeof productTeamServices>;
  readonly productTeamServiceInstances: Repository<typeof productTeamServiceInstances>;
  readonly instanceCapabilities: Repository<typeof instanceCapabilities>;
  readonly businessUnits: Repository<typeof businessUnits>;
  readonly businessUnitProductTeamServices: Repository<typeof businessUnitProductTeamServices>;
  readonly pages: Repository<typeof pages>;
  readonly redirects: Repository<typeof redirects>;
  readonly users: UserRepository;
  /** What the data migration needs to know about the database, and its lock. */
  readonly migration: MigrationRepository;
  /** Reads the audit log. Entries are only added by the writes above. */
  readonly auditLog: AuditLogRepository;
  /** The content sync's runs and used token IDs, and its locks. Not audited. */
  readonly contentSync: ContentSyncRepository;
  /**
   * Runs `work` with repositories bound to one transaction, so several writes
   * (and their audit entries) are kept or rolled back together. If `work`
   * throws, everything it wrote is rolled back and the error is rethrown.
   */
  transaction<R>(work: (repositories: TransactionRepositories) => Promise<R>): Promise<R>;
}

/** Every repository, bound to the pool. */
export interface Repositories extends TransactionRepositories {
  /**
   * Read models for the catalogue's detail pages. Not offered inside
   * transaction(): each read model is loaded from its own consistent snapshot
   * of the database, which an open transaction can't give.
   */
  readonly catalogue: CatalogueReadRepository;
  /** Pages for the policies and guidance read pages. */
  readonly content: ContentReadRepository;
  /** Finds where old addresses now go, for the read pages. */
  readonly redirectLookup: RedirectLookup;
  /** Searches the search_index view. */
  readonly search: SearchRepository;
}

const factories = {
  vendors: createRepository(vendors, "vendor"),
  suppliers: createRepository(suppliers, "supplier"),
  tools: createRepository(tools, "tool"),
  supplierTools: createRepository(supplierTools, "supplier_tool"),
  contracts: createRepository(contracts, "contract"),
  ownershipLevels: createRepository(ownershipLevels, "ownership_level"),
  instances: createRepository(instances, "instance"),
  capabilities: createRepository(capabilities, "capability"),
  capabilityTools: createRepository(capabilityTools, "capability_tool"),
  productTeamServices: createRepository(productTeamServices, "product_team_service"),
  productTeamServiceInstances: createRepository(
    productTeamServiceInstances,
    "product_team_service_instance",
  ),
  instanceCapabilities: createRepository(instanceCapabilities, "instance_capability"),
  businessUnits: createRepository(businessUnits, "business_unit"),
  businessUnitProductTeamServices: createRepository(
    businessUnitProductTeamServices,
    "business_unit_product_team_service",
  ),
  pages: createRepository(pages, "page"),
  redirects: createRepository(redirects, "redirect"),
  users: createUserRepository,
} as const;

function createTransactionRepositories(executor: Executor): TransactionRepositories {
  return {
    vendors: factories.vendors(executor),
    suppliers: factories.suppliers(executor),
    tools: factories.tools(executor),
    supplierTools: factories.supplierTools(executor),
    contracts: factories.contracts(executor),
    ownershipLevels: factories.ownershipLevels(executor),
    instances: factories.instances(executor),
    capabilities: factories.capabilities(executor),
    capabilityTools: factories.capabilityTools(executor),
    productTeamServices: factories.productTeamServices(executor),
    productTeamServiceInstances: factories.productTeamServiceInstances(executor),
    instanceCapabilities: factories.instanceCapabilities(executor),
    businessUnits: factories.businessUnits(executor),
    businessUnitProductTeamServices: factories.businessUnitProductTeamServices(executor),
    pages: factories.pages(executor),
    redirects: factories.redirects(executor),
    users: factories.users(executor),
    migration: createMigrationRepository(executor),
    auditLog: createAuditLogRepository(executor),
    contentSync: createContentSyncRepository(executor),
    transaction<R>(work: (repositories: TransactionRepositories) => Promise<R>): Promise<R> {
      return runInTransaction(executor, (tx) => work(createTransactionRepositories(tx)));
    },
  };
}

/** The repositories, bound to the pool. */
export function createRepositories(db: Database): Repositories {
  return {
    ...createTransactionRepositories(db),
    catalogue: createCatalogueReadRepository(db),
    content: createContentReadRepository(db),
    redirectLookup: createRedirectLookup(db),
    search: createSearchRepository(db),
  };
}

export interface RepositoryConnection {
  readonly repositories: Repositories;
  /** Closes every connection in the pool. Call once when shutting down. */
  close(): Promise<void>;
}

/** Opens a connection pool and returns the repositories bound to it. */
export function connectRepositories(
  databaseUrl: string,
  options: ConnectOptions = {},
): RepositoryConnection {
  const connection = connect(databaseUrl, options);
  return {
    repositories: createRepositories(connection.db),
    close: () => connection.close(),
  };
}
