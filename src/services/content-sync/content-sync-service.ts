import { createHash } from "node:crypto";
import { parsePageFile, type PageDraft } from "../../content-sync/front-matter.js";
import { rewriteImageLinks } from "../../content-sync/image-links.js";
import { imageContentType, imageMatchesExtension } from "../../content-sync/images.js";
import {
  MAX_MANIFEST_BYTES,
  pageFileTarget,
  parseManifest,
  type ContentSyncEnvironment,
  type ContentSyncMode,
  type Manifest,
  type ManifestFile,
} from "../../content-sync/manifest.js";
import {
  ObjectStoreError,
  objectKey,
  type ContentAssetStore,
  type ContentObjectStore,
} from "../../content-sync/object-store.js";
import {
  filesToDownload,
  planSync,
  SyncPlanError,
  type ExistingPage,
  type PlanFile,
  type RemovalLimit,
  type SyncPlan,
} from "../../content-sync/planner.js";
import { parseManifestKey, type SyncTokenClaims } from "../../content-sync/sync-token.js";
import type { Logger } from "../../lib/logger.js";
import {
  RepositoryError,
  type ContentSyncRunRecord,
  type NewContentSyncRun,
  type Repositories,
  type TransactionRepositories,
} from "../../repositories/index.js";
import { systemActor, type Actor } from "../audit/actor.js";

// Turns a manifest the content repository uploaded into audited page changes.
//
// accept() runs while the Lambda waits: it reads and checks the manifest, and
// queues a run, recording the token's ID in the same transaction so it can't
// be used again. If nothing could be recorded (S3 couldn't be read), the token
// isn't used up, so the Lambda can try again with it. The work is
// done in the background, one run at a time across every task (a Postgres
// advisory lock), so a large sync isn't cut off by the load balancer.
// Everything a run changes is written in one transaction through repos.pages
// and repos.redirects, as system:content_sync, so each change has its audit
// row and a run that fails writes nothing.

/** Why a manifest was refused. Safe to log and return: it says nothing about the content. */
export type SyncRefusal =
  | "manifest_key"
  | "manifest_unreadable"
  | "manifest_hash"
  | "manifest_invalid"
  | "environment"
  | "mode"
  | "not_newer";

export type AcceptResult =
  | { readonly outcome: "accepted"; readonly runId: number }
  | { readonly outcome: "replayed" }
  | { readonly outcome: "refused"; readonly reason: SyncRefusal; readonly runId?: number }
  /** S3 couldn't be read. Nothing was queued, so the Lambda should try again. */
  | { readonly outcome: "unavailable" };

export interface ContentSyncSettings {
  readonly environment: ContentSyncEnvironment;
  /** The modes this environment accepts. Production never accepts `reset`, whatever this says. */
  readonly allowedModes: readonly ContentSyncMode[];
  /** How many pages one `apply` run may remove. Always applied on production. */
  readonly removalLimit?: Omit<RemovalLimit, "enforced">;
}

export interface ContentSyncDependencies {
  readonly repositories: Repositories;
  readonly store: ContentObjectStore;
  /** Where images are copied to, for the app to serve. */
  readonly assets: ContentAssetStore;
  readonly logger: Logger;
  readonly settings: ContentSyncSettings;
  /** How often to look for waiting runs, in case a trigger was missed. */
  readonly pollIntervalMs?: number;
  /** The time now. For tests. */
  readonly now?: () => Date;
}

export interface ContentSyncService {
  /** Checks a verified token's manifest and queues a run for it. */
  accept(claims: SyncTokenClaims): Promise<AcceptResult>;
  /**
   * Processes waiting runs until there are none, unless another task is
   * processing. Resolves when it has finished. Never rejects: failures are
   * recorded on the run and logged.
   */
  processQueued(): Promise<void>;
  /** Starts processing in the background, and looks for waiting runs every so often. */
  start(): void;
  /** Stops starting runs, and waits for the one in progress, if any. */
  stop(): Promise<void>;
}

/** The modes an environment accepts: never `reset` on production. */
export function allowedModesFor(settings: ContentSyncSettings): readonly ContentSyncMode[] {
  return settings.environment === "production"
    ? settings.allowedModes.filter((mode) => mode !== "reset")
    : settings.allowedModes;
}

export const DEFAULT_REMOVAL_LIMIT: Omit<RemovalLimit, "enforced"> = {
  maxShare: 0.25,
  minimum: 5,
};
const DEFAULT_POLL_INTERVAL_MS = 60_000;
/** How many objects are downloaded at once. */
const DOWNLOAD_CONCURRENCY = 4;
/** The length of content_sync_runs.error_summary. */
const MAX_ERROR_SUMMARY_LENGTH = 500;
/** How many of a run's page issues are recorded. */
const MAX_PAGE_ISSUES = 5;

/** A run that can't go ahead. `refused` when it is a rule, `failed` when something broke. */
class RunStopped extends Error {
  constructor(
    readonly status: "refused" | "failed",
    message: string,
  ) {
    super(message);
  }
}

function sha256Hex(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/** UTF-8 text, or undefined if the bytes aren't valid UTF-8. */
function utf8(data: Buffer): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return undefined;
  }
}

function truncate(text: string): string {
  return text.length <= MAX_ERROR_SUMMARY_LENGTH
    ? text
    : `${text.slice(0, MAX_ERROR_SUMMARY_LENGTH - 3)}...`;
}

/**
 * The audit log's change summary for every change a run makes. The PR number
 * and subject are as the uploader gave them.
 */
export function changeSummaryFor(run: {
  readonly mode: string | null;
  readonly commitSha: string;
  readonly claimedPr: number | null;
  readonly claimedSubject: string | null;
}): string {
  const shortSha = run.commitSha.slice(0, 7);
  if (run.mode === "reset") return `Content repository: reset to ${shortSha}`;
  const where = run.claimedPr === null ? shortSha : `#${run.claimedPr} at ${shortSha}`;
  const subject = run.claimedSubject ?? "";
  return subject === ""
    ? `Content repository: ${where}`
    : `Content repository: ${where}: ${subject}`;
}

/** A message safe to store and log: never page content, a token or a query's values. */
function safeSummary(error: unknown): string {
  if (
    error instanceof RunStopped ||
    error instanceof SyncPlanError ||
    error instanceof ObjectStoreError ||
    // Its message names only the record type, the kind of failure and the constraint.
    error instanceof RepositoryError
  ) {
    return truncate(error.message);
  }
  return "the run failed unexpectedly";
}

function toExistingPage(page: Awaited<ReturnType<Repositories["pages"]["list"]>>[number]) {
  const existing: ExistingPage = {
    id: page.id,
    slug: page.slug,
    title: page.title,
    pageType: page.pageType,
    summary: page.summary,
    bodyMarkdown: page.bodyMarkdown,
    ownerName: page.ownerName,
    ownerContact: page.ownerContact,
    productTeamServiceId: page.productTeamServiceId,
    status: page.status,
    lastReviewedAt: page.lastReviewedAt,
    publishedAt: page.publishedAt,
  };
  return existing;
}

/** Runs `work` on each item, at most `limit` at a time. */
async function eachLimited<T>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      if (item !== undefined) await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

export function createContentSyncService(
  dependencies: ContentSyncDependencies,
): ContentSyncService {
  const { repositories: repos, store, assets, settings } = dependencies;
  const logger = dependencies.logger.child({ component: "content-sync" });
  const { environment } = settings;
  const allowedModes = allowedModesFor(settings);
  const removalLimit = settings.removalLimit ?? DEFAULT_REMOVAL_LIMIT;
  const now = dependencies.now ?? (() => new Date());

  /** Reads the manifest and checks it against the hash the token was signed with. */
  const readManifest = async (
    key: string,
    expectedSha256: string,
  ): Promise<
    | { readonly ok: true; readonly manifest: Manifest; readonly uploadedAt: Date | undefined }
    | { readonly ok: false; readonly reason: SyncRefusal; readonly detail: string }
  > => {
    const stored = await store.get(key, MAX_MANIFEST_BYTES);
    if (sha256Hex(stored.body) !== expectedSha256) {
      return {
        ok: false,
        reason: "manifest_hash",
        detail: "the manifest's SHA-256 is not the one signed",
      };
    }
    const text = utf8(stored.body);
    if (text === undefined) {
      return { ok: false, reason: "manifest_invalid", detail: "the manifest is not UTF-8" };
    }
    const parsed = parseManifest(text);
    if (!parsed.ok) {
      return { ok: false, reason: "manifest_invalid", detail: parsed.issues.join("; ") };
    }
    return { ok: true, manifest: parsed.manifest, uploadedAt: stored.lastModified };
  };

  /** A refusal to record, or the run to queue. */
  type Decision =
    | {
        readonly kind: "refuse";
        readonly reason: SyncRefusal;
        readonly detail: string;
        readonly claimed: Partial<NewContentSyncRun>;
      }
    | { readonly kind: "queue"; readonly manifest: Manifest; readonly sequence: number };

  /** Reads the manifest and decides what to do with it. Throws ObjectStoreError "failed" if S3 can't be read. */
  const decide = async (claims: SyncTokenClaims, commit: string): Promise<Decision> => {
    const refuse = (
      reason: SyncRefusal,
      detail: string,
      claimed: Partial<NewContentSyncRun> = {},
    ): Decision => ({ kind: "refuse", reason, detail, claimed });

    let read;
    try {
      read = await readManifest(claims.manifestKey, claims.manifestSha256);
    } catch (error) {
      if (error instanceof ObjectStoreError && error.kind !== "failed") {
        return refuse("manifest_unreadable", error.message);
      }
      throw error;
    }
    if (!read.ok) return refuse(read.reason, read.detail);

    const { manifest } = read;
    const sequence = read.uploadedAt?.getTime();
    const claimed: Partial<NewContentSyncRun> = {
      mode: manifest.mode,
      claimedPr: manifest.pr ?? null,
      claimedSubject: manifest.subject ?? null,
      sequence: sequence ?? null,
    };
    if (manifest.environment !== environment || manifest.commit !== commit) {
      return refuse("environment", "the manifest is for another environment or commit", claimed);
    }
    if (!allowedModes.includes(manifest.mode)) {
      return refuse("mode", `${manifest.mode} is not allowed on ${environment}`, claimed);
    }
    if (sequence === undefined) {
      return refuse("manifest_unreadable", "S3 gave no upload time", claimed);
    }
    return { kind: "queue", manifest, sequence };
  };

  const accept = async (claims: SyncTokenClaims): Promise<AcceptResult> => {
    const key = parseManifestKey(claims.manifestKey);
    const log = logger.child({ manifestCommit: key?.commit });
    if (key === undefined || key.environment !== environment) {
      // Not this environment's manifest: nothing to record it against.
      log.warn("content sync manifest refused", { reason: "manifest_key" });
      return { outcome: "refused", reason: "manifest_key" };
    }

    let decision: Decision;
    try {
      decision = await decide(claims, key.commit);
    } catch (error) {
      log.error("content sync could not read the manifest", {
        reason: error instanceof Error ? error.name : "unknown",
      });
      return { outcome: "unavailable" };
    }

    const base = {
      environment,
      commitSha: key.commit,
      manifestKey: claims.manifestKey,
      manifestSha256: claims.manifestSha256,
    };
    const result = await repos.transaction(async (tx): Promise<AcceptResult> => {
      // In the same transaction as the run, so the token is used up only if the run is recorded.
      if (!(await tx.contentSync.recordJti(claims.jti, claims.expiresAt, now()))) {
        return { outcome: "replayed" };
      }
      const refuse = async (
        reason: SyncRefusal,
        detail: string,
        claimed: Partial<NewContentSyncRun>,
      ): Promise<AcceptResult> => {
        const run = await tx.contentSync.insertRun({
          ...base,
          mode: null,
          claimedPr: null,
          sequence: null,
          ...claimed,
          status: "refused",
          errorSummary: truncate(`${reason}: ${detail}`),
        });
        return { outcome: "refused", reason, runId: run.id };
      };
      if (decision.kind === "refuse") {
        return await refuse(decision.reason, decision.detail, decision.claimed);
      }

      const { manifest, sequence } = decision;
      const claimed = {
        mode: manifest.mode,
        claimedPr: manifest.pr ?? null,
        claimedSubject: manifest.subject ?? null,
        sequence,
      };
      await tx.contentSync.lockQueue();
      const last = await tx.contentSync.lastSucceeded(environment);
      const waiting = await tx.contentSync.findQueued(environment);
      const newest = Math.max(last?.sequence ?? -1, waiting?.sequence ?? -1);
      if (sequence <= newest) {
        return await refuse("not_newer", "a newer run has been applied or is waiting", claimed);
      }
      if (waiting !== undefined) {
        // At most one run waits: the newer one replaces it.
        await tx.contentSync.finishRun(waiting.id, "queued", {
          status: "refused",
          errorSummary: "not_newer: replaced by a newer run",
        });
      }
      const run = await tx.contentSync.insertRun({ ...base, ...claimed, status: "queued" });
      return { outcome: "accepted", runId: run.id };
    });

    if (result.outcome === "accepted") {
      log.info("content sync run queued", { runId: result.runId });
      void processQueued();
    } else if (result.outcome === "replayed") {
      log.warn("content sync token refused", { reason: "replayed" });
    } else if (result.outcome === "refused") {
      log.warn("content sync manifest refused", {
        runId: result.runId,
        reason: result.reason,
        ...(decision.kind === "refuse" ? { detail: decision.detail } : {}),
      });
    }
    return result;
  };

  /** Downloads and reads the page files that changed. Throws if any can't be used. */
  const readDrafts = async (
    files: readonly PlanFile[],
    sizes: ReadonlyMap<string, number>,
    imagePaths: ReadonlySet<string>,
  ) => {
    const drafts = new Map<string, PageDraft>();
    const issues: string[] = [];
    await eachLimited(files, DOWNLOAD_CONCURRENCY, async (file) => {
      const target = pageFileTarget(file.path);
      const size = sizes.get(file.path) ?? 0;
      if (target === undefined) {
        issues.push(`${file.path}: not a page file`);
        return;
      }
      let stored;
      try {
        stored = await store.get(objectKey(file.sha256), size);
      } catch (error) {
        if (!(error instanceof ObjectStoreError) || error.kind === "failed") throw error;
        issues.push(`${file.path}: ${error.message}`);
        return;
      }
      if (stored.body.length !== size || sha256Hex(stored.body) !== file.sha256) {
        issues.push(`${file.path}: the object does not match its size and SHA-256`);
        return;
      }
      const text = utf8(stored.body);
      if (text === undefined) {
        issues.push(`${file.path}: not UTF-8`);
        return;
      }
      const parsed = parsePageFile(text, target);
      if (!parsed.ok) {
        issues.push(...parsed.issues.map((issue) => `${file.path}: ${issue}`));
        return;
      }
      const linked = rewriteImageLinks(parsed.draft.bodyMarkdown, file.path, imagePaths);
      if (linked.ok) drafts.set(file.path, { ...parsed.draft, bodyMarkdown: linked.markdown });
      else issues.push(...linked.issues.map((issue) => `${file.path}: ${issue}`));
    });
    if (issues.length > 0) {
      throw new SyncPlanError(issues.sort().slice(0, MAX_PAGE_ISSUES).join("; "));
    }
    return drafts;
  };

  /**
   * Copies the images that changed to the assets bucket, checking each one
   * against the manifest and its extension first. A reset copies every image.
   * Throws if any can't be used, before anything is written to the database.
   */
  const copyImages = async (
    files: readonly ManifestFile[],
    previous: ReadonlyMap<string, string>,
    mode: ContentSyncMode,
  ): Promise<number> => {
    const changed = files.filter(
      (file) => mode === "reset" || previous.get(file.path) !== file.sha256,
    );
    const issues: string[] = [];
    await eachLimited(changed, DOWNLOAD_CONCURRENCY, async (file) => {
      const contentType = imageContentType(file.path);
      if (contentType === undefined) {
        issues.push(`${file.path}: not an image file`);
        return;
      }
      let stored;
      try {
        stored = await store.get(objectKey(file.sha256), file.size);
      } catch (error) {
        if (!(error instanceof ObjectStoreError) || error.kind === "failed") throw error;
        issues.push(`${file.path}: ${error.message}`);
        return;
      }
      if (stored.body.length !== file.size || sha256Hex(stored.body) !== file.sha256) {
        issues.push(`${file.path}: the object does not match its size and SHA-256`);
        return;
      }
      if (!imageMatchesExtension(file.path, stored.body)) {
        issues.push(`${file.path}: the file is not the type its extension says`);
        return;
      }
      await assets.put(file.path, stored.body, contentType);
    });
    if (issues.length > 0) {
      throw new SyncPlanError(issues.sort().slice(0, MAX_PAGE_ISSUES).join("; "));
    }
    return changed.length;
  };

  /** Writes a plan through the repositories, in the open transaction. */
  const applyPlan = async (
    tx: TransactionRepositories,
    plan: SyncPlan,
    actor: Actor,
    summary: string,
  ) => {
    const options = { changeSummary: summary };
    const counts = {
      pagesCreated: 0,
      pagesUpdated: 0,
      pagesMoved: 0,
      pagesRemoved: 0,
      /** Planned updates the repository found changed nothing. */
      pagesUnchanged: 0,
      redirectsWritten: 0,
    };
    // Removals first, so nothing else is blocked by a page that is going.
    for (const removal of plan.removals) {
      await tx.pages.remove(removal.pageId, actor, options);
      counts.pagesRemoved += 1;
    }
    for (const update of plan.updates) {
      const result = await tx.pages.update(update.pageId, update.changes, actor, options);
      if (update.moved) counts.pagesMoved += 1;
      else if (result.changedFields.length > 0) counts.pagesUpdated += 1;
      else counts.pagesUnchanged += 1;
    }
    for (const values of plan.creates) {
      await tx.pages.create(values, actor, options);
      counts.pagesCreated += 1;
    }
    for (const redirect of plan.redirects) {
      if (redirect.kind === "create") {
        await tx.redirects.create(
          { oldPath: redirect.oldPath, newPath: redirect.newPath },
          actor,
          options,
        );
      } else if (redirect.kind === "update") {
        await tx.redirects.update(redirect.id, { newPath: redirect.newPath }, actor, options);
      } else {
        await tx.redirects.remove(redirect.id, actor, options);
      }
      counts.redirectsWritten += 1;
    }
    return counts;
  };

  /** Does one run's work inside the processing transaction. */
  const processRun = async (tx: TransactionRepositories, run: ContentSyncRunRecord) => {
    const last = await tx.contentSync.lastSucceeded(environment);
    if (run.sequence === null || (last?.sequence != null && run.sequence <= last.sequence)) {
      throw new RunStopped("refused", "not_newer: a newer run has been applied");
    }
    const read = await readManifest(run.manifestKey, run.manifestSha256);
    if (!read.ok) throw new RunStopped("refused", `${read.reason}: ${read.detail}`);
    const { manifest } = read;
    if (manifest.mode !== run.mode) {
      throw new RunStopped(
        "refused",
        "mode: the manifest's mode is not the one it was queued with",
      );
    }
    if (!allowedModes.includes(manifest.mode)) {
      throw new RunStopped("refused", `mode: ${manifest.mode} is not allowed on ${environment}`);
    }

    const pageFiles = manifest.files.filter((file) => file.kind === "page");
    const imageFiles = manifest.files.filter((file) => file.kind === "image");
    const sizes = new Map(pageFiles.map((file) => [file.path, file.size]));
    // The last run's applied files are pages and images, kept apart here.
    const applied = last?.appliedFiles ?? [];
    const previous = new Map(
      applied
        .filter((file) => pageFileTarget(file.path) !== undefined)
        .map((file) => [file.path, file.sha256]),
    );
    const previousImages = new Map(
      applied
        .filter((file) => pageFileTarget(file.path) === undefined)
        .map((file) => [file.path, file.sha256]),
    );
    const pages = (await tx.pages.list()).map(toExistingPage);
    const wanted = filesToDownload(
      manifest.mode,
      pageFiles,
      previous,
      new Set(pages.map((page) => page.slug)),
    );
    const drafts = await readDrafts(wanted, sizes, new Set(imageFiles.map((file) => file.path)));
    const services = await tx.productTeamServices.list();
    const redirects = await tx.redirects.list();

    const plan = planSync({
      mode: manifest.mode,
      files: pageFiles.map(({ path, sha256 }) => ({ path, sha256 })),
      previous,
      drafts,
      pages,
      redirects: redirects.map(({ id, oldPath, newPath }) => ({ id, oldPath, newPath })),
      serviceIds: new Map(services.map((service) => [service.slug, service.id])),
      removalLimit: {
        ...removalLimit,
        // Production always has the limit, whatever the mode.
        enforced: manifest.mode === "apply" || environment === "production",
      },
    });

    // Images go first, and only once the plan is known to be good, so a refused
    // run copies nothing. A run that then fails leaves images nothing links to yet.
    const imagesCopied = await copyImages(imageFiles, previousImages, manifest.mode);
    logger.info("content sync images copied", { runId: run.id, count: imagesCopied });

    const actor = systemActor("content_sync", { requestId: String(run.id) });
    return await tx.transaction(async (inner) => {
      const written = await applyPlan(inner, plan, actor, changeSummaryFor(run));
      const counts = { ...written, pagesUnchanged: written.pagesUnchanged + plan.unchanged };
      const finished = await inner.contentSync.finishRun(run.id, "running", {
        status: "succeeded",
        ...counts,
        appliedFiles: [
          ...plan.appliedFiles,
          ...imageFiles.map(({ path, sha256 }) => ({ path, sha256 })),
        ],
        errorSummary: null,
      });
      // Marked failed meanwhile: undo the changes rather than contradict it.
      if (!finished) throw new RunStopped("failed", "the run was no longer running");
      return counts;
    });
  };

  /** Processes the waiting run, if there is one. Returns false when there is nothing to do. */
  const processNext = (): Promise<boolean> =>
    repos.transaction(async (tx) => {
      // Held until this transaction ends, so only one task processes at a time.
      if (!(await tx.contentSync.tryLockProcessing())) return false;
      // With the lock held, any run still marked running was interrupted,
      // for example by a deploy. Written outside this transaction, so the
      // status is seen at once and kept whatever happens next.
      const interrupted = await repos.contentSync.failRunning(
        environment,
        "interrupted: the app stopped before the run finished",
      );
      if (interrupted > 0)
        logger.error("content sync runs were interrupted", { count: interrupted });

      const run = await repos.contentSync.claimQueued(environment);
      if (run === undefined) return false;
      const log = logger.child({ runId: run.id, manifestCommit: run.commitSha });
      log.info("content sync run started", { mode: run.mode });
      try {
        const counts = await processRun(tx, run);
        log.info("content sync run succeeded", counts);
      } catch (error) {
        const status = error instanceof RunStopped ? error.status : "failed";
        const errorSummary = safeSummary(error);
        await repos.contentSync.finishRun(run.id, "running", { status, errorSummary });
        log.error(`content sync run ${status}`, {
          reason: errorSummary,
          ...(errorSummary === "the run failed unexpectedly"
            ? { errorName: error instanceof Error ? error.name : "unknown" }
            : {}),
        });
      }
      return true;
    });

  let active: Promise<void> | undefined;
  /** Set by stop(), so no run starts while the app shuts down. */
  let stopped = false;
  /** How many times processing has been asked for, so a request made while running isn't missed. */
  let requests = 0;
  let timer: NodeJS.Timeout | undefined;

  const loop = async (): Promise<void> => {
    try {
      let handled;
      do {
        handled = requests;
        while (!stopped && (await processNext())) {
          // Keep going until nothing is waiting.
        }
      } while (!stopped && handled !== requests);
    } catch (error) {
      logger.error("content sync could not process runs", {
        errorName: error instanceof Error ? error.name : "unknown",
        reason: safeSummary(error),
      });
    }
  };

  const processQueued = (): Promise<void> => {
    if (stopped) return active ?? Promise.resolve();
    requests += 1;
    if (active !== undefined) {
      // Asked again while running: the loop looks once more before stopping.
      return active;
    }
    active = loop().finally(() => {
      active = undefined;
    });
    return active;
  };

  return {
    accept,
    processQueued,
    start() {
      if (timer !== undefined) return;
      timer = setInterval(() => {
        void processQueued();
      }, dependencies.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
      timer.unref();
      void processQueued();
    },
    async stop() {
      stopped = true;
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
      await active;
    },
  };
}
