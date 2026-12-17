import type {
  AuditAction,
  AuditEntry,
  EntityType,
  SluggedEntityType,
  TransactionRepositories,
} from "../../repositories/index.js";

export const DEFAULT_HISTORY_LIMIT = 50;
export const MAX_HISTORY_LIMIT = 500;
export const DEFAULT_RECENT_CHANGES_LIMIT = 20;
export const MAX_RECENT_CHANGES_LIMIT = 100;

export interface HistoryOptions {
  /** How many entries to return. Defaults to 50, and is capped at 500. */
  readonly limit?: number | undefined;
}

export interface RecentChangesOptions {
  /** How many entries to return. Defaults to 20, and is capped at 100. */
  readonly limit?: number | undefined;
  /** Only changes to these types of record. An empty list returns nothing. */
  readonly entityTypes?: readonly EntityType[] | undefined;
  /** How many of the newest entries to skip, for paging. Defaults to 0. */
  readonly offset?: number | undefined;
}

/** When a record last changed, and who changed it. */
export interface LastUpdated {
  readonly at: Date;
  /** The editor's name, or their email when the change has no name, or a system actor. */
  readonly by: string;
  /** The editor's email, or a system actor such as "system:data_migration". */
  readonly subject: string;
  readonly action: AuditAction;
}

export interface AuditService {
  /** Every recorded change to one record, newest first. Kept after the record is deleted. */
  historyFor(
    entityType: EntityType,
    entityId: number,
    options?: HistoryOptions,
  ): Promise<AuditEntry[]>;
  /** The latest changes to any record, newest first. */
  recentChanges(options?: RecentChangesOptions): Promise<AuditEntry[]>;
  /** One recorded change, or undefined if there is none with this id. */
  entry(id: number): Promise<AuditEntry | undefined>;
  /**
   * The latest recorded change to a record, or undefined if it has none.
   * Updates that changed nothing aren't recorded, so they don't count.
   */
  lastUpdated(entityType: EntityType, entityId: number): Promise<LastUpdated | undefined>;
  /** As historyFor, for the record with this slug, so it needn't wait for the record's id. */
  historyBySlug(
    entityType: SluggedEntityType,
    slug: string,
    options?: HistoryOptions,
  ): Promise<AuditEntry[]>;
}

export function lastUpdatedFrom(latest: AuditEntry | undefined): LastUpdated | undefined {
  if (latest === undefined) return undefined;
  return {
    at: latest.createdAt,
    by: latest.actorName,
    subject: latest.actorSubject,
    action: latest.action,
  };
}

function checkedLimit(limit: number | undefined, fallback: number, maximum: number): number {
  if (limit === undefined) return fallback;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError("limit must be a whole number of at least 1");
  }
  return Math.min(limit, maximum);
}

export function createAuditService(
  repositories: Pick<TransactionRepositories, "auditLog">,
): AuditService {
  const { auditLog } = repositories;

  return {
    async historyFor(entityType, entityId, options = {}) {
      const limit = checkedLimit(options.limit, DEFAULT_HISTORY_LIMIT, MAX_HISTORY_LIMIT);
      return await auditLog.historyFor(entityType, entityId, limit);
    },

    async recentChanges(options = {}) {
      const limit = checkedLimit(
        options.limit,
        DEFAULT_RECENT_CHANGES_LIMIT,
        MAX_RECENT_CHANGES_LIMIT,
      );
      const offset = options.offset ?? 0;
      if (!Number.isSafeInteger(offset) || offset < 0) {
        throw new RangeError("offset must be a whole number of at least 0");
      }
      return await auditLog.recent(limit, options.entityTypes, offset);
    },

    async entry(id) {
      return await auditLog.find(id);
    },

    async lastUpdated(entityType, entityId) {
      const [latest] = await auditLog.historyFor(entityType, entityId, 1);
      return lastUpdatedFrom(latest);
    },

    async historyBySlug(entityType, slug, options = {}) {
      const limit = checkedLimit(options.limit, DEFAULT_HISTORY_LIMIT, MAX_HISTORY_LIMIT);
      return await auditLog.historyBySlug(entityType, slug, limit);
    },
  };
}
