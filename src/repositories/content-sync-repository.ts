import { and, desc, eq, lt, sql } from "drizzle-orm";
import { contentSyncRuns, contentSyncSeenJtis } from "../db/schema/index.js";
import { RepositoryError, toRepositoryError } from "./errors.js";
import { isTransaction, type Executor } from "./executor.js";

/**
 * The content sync's own records: its runs, and the token IDs it has accepted.
 * These record what the sync did rather than content, so they are not audited;
 * the page and redirect changes a run makes go through their own repositories
 * and are audited there.
 */

export type ContentSyncRunRecord = typeof contentSyncRuns.$inferSelect;
export type ContentSyncRunStatus = "queued" | "running" | "succeeded" | "failed" | "refused";

/** The values for a new run. */
export type NewContentSyncRun = Pick<
  typeof contentSyncRuns.$inferInsert,
  "environment" | "commitSha" | "manifestKey" | "manifestSha256" | "mode" | "claimedPr"
> & {
  readonly claimedSubject?: string | null | undefined;
  readonly sequence: number | null;
  readonly status: "queued" | "refused";
  readonly errorSummary?: string | null | undefined;
};

/** What finishing a run records. */
export type ContentSyncRunOutcome = Partial<
  Pick<
    typeof contentSyncRuns.$inferInsert,
    | "pagesCreated"
    | "pagesUpdated"
    | "pagesMoved"
    | "pagesRemoved"
    | "pagesUnchanged"
    | "redirectsWritten"
    | "errorSummary"
    | "appliedFiles"
  >
> & { readonly status: "succeeded" | "failed" | "refused" };

// Any fixed numbers work, as long as nothing else in the app uses them. The
// data migration's lock is 581_903_455.
/** Held while a run is processed, so only one runs at a time across every task. */
const PROCESSING_LOCK_KEY = 581_903_456;
/** Held while a run is queued, so two arriving together can't both be the one waiting. */
const QUEUE_LOCK_KEY = 581_903_457;

export interface ContentSyncRepository {
  /**
   * Records a token ID as used, until it expires. Returns false if it has
   * been used before. Token IDs that have expired are cleared first.
   */
  recordJti(jti: string, expiresAt: Date): Promise<boolean>;
  /**
   * Takes the queue's lock until the open transaction ends, waiting for it if
   * another request holds it. Only works inside transaction().
   */
  lockQueue(): Promise<void>;
  /**
   * Takes the processing lock until the open transaction ends. Returns false,
   * without waiting, if another task holds it. Only works inside transaction().
   */
  tryLockProcessing(): Promise<boolean>;
  getRun(id: number): Promise<ContentSyncRunRecord | undefined>;
  /** The latest run that succeeded for the environment, by sequence. */
  lastSucceeded(environment: string): Promise<ContentSyncRunRecord | undefined>;
  /** The run waiting to be processed for the environment, if there is one. */
  findQueued(environment: string): Promise<ContentSyncRunRecord | undefined>;
  insertRun(values: NewContentSyncRun): Promise<ContentSyncRunRecord>;
  /** Marks the waiting run as running and returns it, or undefined if none is waiting. */
  claimQueued(environment: string): Promise<ContentSyncRunRecord | undefined>;
  /**
   * Records how a run ended, if it is still `from`. Returns false, changing
   * nothing, if it isn't.
   */
  finishRun(
    id: number,
    from: "queued" | "running",
    outcome: ContentSyncRunOutcome,
  ): Promise<boolean>;
  /** Marks every running run for the environment as failed. Returns how many there were. */
  failRunning(environment: string, errorSummary: string): Promise<number>;
}

export function createContentSyncRepository(executor: Executor): ContentSyncRepository {
  const run = async <R>(
    operation: () => Promise<R>,
    kind: "read" | "create" | "update",
  ): Promise<R> => {
    try {
      return await operation();
    } catch (error) {
      throw toRepositoryError(error, "content_sync_run", kind);
    }
  };

  const requireTransaction = (): Executor => {
    if (!isTransaction(executor)) {
      throw new RepositoryError("failed", "content_sync_run", { operation: "read" });
    }
    return executor;
  };

  return {
    recordJti: (jti, expiresAt) =>
      run(async () => {
        await executor
          .delete(contentSyncSeenJtis)
          .where(lt(contentSyncSeenJtis.expiresAt, sql`now()`));
        const inserted = await executor
          .insert(contentSyncSeenJtis)
          .values({ jti, expiresAt })
          .onConflictDoNothing()
          .returning({ jti: contentSyncSeenJtis.jti });
        return inserted.length === 1;
      }, "create"),

    lockQueue: async () => {
      const tx = requireTransaction();
      await run(() => tx.execute(sql`SELECT pg_advisory_xact_lock(${QUEUE_LOCK_KEY})`), "read");
    },

    tryLockProcessing: async () => {
      const tx = requireTransaction();
      return await run(async () => {
        const result = await tx.execute<{ locked: boolean }>(
          sql`SELECT pg_try_advisory_xact_lock(${PROCESSING_LOCK_KEY}) AS locked`,
        );
        return result.rows[0]?.locked === true;
      }, "read");
    },

    getRun: (id) =>
      run(async () => {
        const [row] = await executor
          .select()
          .from(contentSyncRuns)
          .where(eq(contentSyncRuns.id, id));
        return row;
      }, "read"),

    lastSucceeded: (environment) =>
      run(async () => {
        const [row] = await executor
          .select()
          .from(contentSyncRuns)
          .where(
            and(
              eq(contentSyncRuns.environment, environment),
              eq(contentSyncRuns.status, "succeeded"),
            ),
          )
          .orderBy(desc(contentSyncRuns.sequence), desc(contentSyncRuns.id))
          .limit(1);
        return row;
      }, "read"),

    findQueued: (environment) =>
      run(async () => {
        const [row] = await executor
          .select()
          .from(contentSyncRuns)
          .where(
            and(
              eq(contentSyncRuns.environment, environment),
              eq(contentSyncRuns.status, "queued"),
            ),
          );
        return row;
      }, "read"),

    insertRun: (values) =>
      run(async () => {
        const finished = values.status === "refused" ? sql`now()` : null;
        const [row] = await executor
          .insert(contentSyncRuns)
          .values({
            environment: values.environment,
            commitSha: values.commitSha,
            manifestKey: values.manifestKey,
            manifestSha256: values.manifestSha256,
            mode: values.mode ?? null,
            claimedPr: values.claimedPr ?? null,
            claimedSubject: values.claimedSubject ?? null,
            sequence: values.sequence,
            status: values.status,
            errorSummary: values.errorSummary ?? null,
            finishedAt: finished,
          })
          .returning();
        if (row === undefined) throw new Error("the database returned no row for the new run");
        return row;
      }, "create"),

    claimQueued: (environment) =>
      run(async () => {
        const [row] = await executor
          .update(contentSyncRuns)
          .set({ status: "running", startedAt: sql`now()`, updatedAt: sql`now()` })
          .where(
            and(
              eq(contentSyncRuns.environment, environment),
              eq(contentSyncRuns.status, "queued"),
            ),
          )
          .returning();
        return row;
      }, "update"),

    finishRun: (id, from, outcome) =>
      run(async () => {
        const updated = await executor
          .update(contentSyncRuns)
          .set({ ...outcome, finishedAt: sql`now()`, updatedAt: sql`now()` })
          .where(and(eq(contentSyncRuns.id, id), eq(contentSyncRuns.status, from)))
          .returning({ id: contentSyncRuns.id });
        return updated.length === 1;
      }, "update"),

    failRunning: (environment, errorSummary) =>
      run(async () => {
        const updated = await executor
          .update(contentSyncRuns)
          .set({
            status: "failed",
            errorSummary,
            finishedAt: sql`now()`,
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(contentSyncRuns.environment, environment),
              eq(contentSyncRuns.status, "running"),
            ),
          )
          .returning({ id: contentSyncRuns.id });
        return updated.length;
      }, "update"),
  };
}
