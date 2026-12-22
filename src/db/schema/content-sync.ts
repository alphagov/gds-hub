import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import { id, timestamps } from "./columns.js";

// The content sync's own records: one row for each manifest the endpoint is
// given, and the token IDs it has already accepted. They record what the sync
// did, so they are not audited themselves; every page and redirect change a
// run makes is audited through the repositories as usual.
//
// Statuses and modes are checked text rather than enums, so a later value can
// be added without changing a type the running code depends on.

/** One sync: a manifest the endpoint accepted or refused, and what came of it. */
export const contentSyncRuns = pgTable(
  "content_sync_runs",
  {
    id: id(),
    environment: varchar("environment", { length: 16 }).notNull(),
    commitSha: varchar("commit_sha", { length: 40 }).notNull(),
    manifestKey: varchar("manifest_key", { length: 255 }).notNull(),
    manifestSha256: varchar("manifest_sha256", { length: 64 }).notNull(),
    // Null when the manifest was refused before its mode could be read.
    mode: varchar("mode", { length: 8 }),
    // As given by the uploader. On development, anyone who can push a branch chooses these.
    claimedPr: integer("claimed_pr"),
    claimedSubject: varchar("claimed_subject", { length: 200 }),
    // When S3 recorded the manifest's upload, in milliseconds. Runs only move forward.
    sequence: bigint("sequence", { mode: "number" }),
    status: varchar("status", { length: 16 }).notNull().default("queued"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    pagesCreated: integer("pages_created").notNull().default(0),
    pagesUpdated: integer("pages_updated").notNull().default(0),
    pagesMoved: integer("pages_moved").notNull().default(0),
    pagesRemoved: integer("pages_removed").notNull().default(0),
    pagesUnchanged: integer("pages_unchanged").notNull().default(0),
    redirectsWritten: integer("redirects_written").notNull().default(0),
    // A short, safe description: never page content or anything from a token.
    errorSummary: varchar("error_summary", { length: 500 }),
    // For a run that succeeded: each page file it applied, with its SHA-256.
    // The next run compares with it to download only what changed.
    appliedFiles: jsonb("applied_files").$type<{ path: string; sha256: string }[]>(),
    ...timestamps(),
  },
  (t) => [
    check("content_sync_runs_environment", sql`${t.environment} IN ('development', 'production')`),
    check("content_sync_runs_commit_format", sql`${t.commitSha} ~ '^[0-9a-f]{40}$'`),
    check("content_sync_runs_manifest_sha256_format", sql`${t.manifestSha256} ~ '^[0-9a-f]{64}$'`),
    check("content_sync_runs_mode", sql`${t.mode} IS NULL OR ${t.mode} IN ('apply', 'reset')`),
    check(
      "content_sync_runs_status",
      sql`${t.status} IN ('queued', 'running', 'succeeded', 'failed', 'refused')`,
    ),
    // At most one waiting and one running run for each environment.
    uniqueIndex("content_sync_runs_one_queued")
      .on(t.environment)
      .where(sql`${t.status} = 'queued'`),
    uniqueIndex("content_sync_runs_one_running")
      .on(t.environment)
      .where(sql`${t.status} = 'running'`),
    index("content_sync_runs_environment_status_idx").on(t.environment, t.status, t.sequence),
  ],
);

/**
 * The `jti` of every sync token accepted, so none is accepted twice. A row can
 * be deleted once its token has expired, because an expired token is refused
 * anyway.
 */
export const contentSyncSeenJtis = pgTable(
  "content_sync_seen_jtis",
  {
    jti: varchar("jti", { length: 128 }).primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("content_sync_seen_jtis_expires_at_idx").on(t.expiresAt)],
);
