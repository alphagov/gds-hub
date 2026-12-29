import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "../../src/db/client.js";
import { auditLog, contentSyncRuns } from "../../src/db/schema/index.js";
import { objectKey } from "../../src/content-sync/object-store.js";
import type { SyncTokenClaims } from "../../src/content-sync/sync-token.js";
import { silentLogger } from "../../src/lib/logger.js";
import {
  createRepositories,
  type Repositories,
  type TransactionRepositories,
} from "../../src/repositories/index.js";
import { SYSTEM_ACTORS, systemActor } from "../../src/services/audit/actor.js";
import {
  createContentSyncService,
  type AcceptResult,
  type ContentSyncService,
} from "../../src/services/content-sync/content-sync-service.js";
import {
  commitSha,
  imageBytes,
  manifestKey,
  MemoryAssets,
  MemoryStore,
  pageText,
  sha256,
} from "../unit/content-sync/fixtures.js";
import { createMigratedTestDatabase, type TestDatabase } from "./test-database.js";

// The content sync against a real database, with the upload bucket in
// memory. Every page and change here is invented.

const SYNC_ACTOR = SYSTEM_ACTORS.content_sync;

let testDatabase: TestDatabase | undefined;
let db: Database;
let repos: Repositories;
let store: MemoryStore;
let assets: MemoryAssets;
let development: ContentSyncService;
let production: ContentSyncService;
/** S3's upload time for the next manifest. Each is a second after the last. */
let uploadedAt = Date.UTC(2026, 11, 1);

interface SyncFile {
  readonly path: string;
  readonly text: string | Buffer;
  /** A page, unless it says otherwise. */
  readonly kind?: "page" | "image";
}

/** A page file, whose text is always a string. */
interface PageFile extends SyncFile {
  readonly text: string;
}

function policy(slug: string, fields: Record<string, unknown> = {}, body?: string): PageFile {
  return {
    path: `policies/${slug}.md`,
    text: pageText({ title: `Title of ${slug}`, type: "policy", ...fields }, body),
  };
}

interface SyncOptions {
  readonly mode?: "apply" | "reset";
  readonly environment?: "development" | "production";
  /** The upload time S3 gives the manifest. A second after the last one, unless given. */
  readonly uploadedAt?: number;
  /** Replaces the manifest's JSON, for a manifest that breaks its schema. */
  readonly manifestText?: string;
}

/** Uploads the files and a manifest as the workflow does, and gives the claims of a token for it. */
function upload(files: readonly SyncFile[], options: SyncOptions = {}): SyncTokenClaims {
  const environment = options.environment ?? "development";
  const commit = commitSha();
  const entries = files.map((file) => ({
    path: file.path,
    ...store.putFile(file.text),
    kind: file.kind ?? "page",
  }));
  const text =
    options.manifestText ??
    JSON.stringify({
      version: 1,
      commit,
      environment,
      mode: options.mode ?? "apply",
      subject: "Update pages",
      files: entries,
    });
  uploadedAt += 1000;
  const key = manifestKey(environment, commit);
  store.put(key, text, new Date(options.uploadedAt ?? uploadedAt));
  return {
    jti: randomUUID(),
    expiresAt: new Date(Date.now() + 300_000),
    manifestKey: key,
    manifestSha256: sha256(text),
  };
}

/** Uploads, accepts and processes a sync, and gives what accept said and the run's record. */
async function sync(files: readonly SyncFile[], options: SyncOptions = {}) {
  const service = options.environment === "production" ? production : development;
  const result = await service.accept(upload(files, options));
  await service.processQueued();
  const run = "runId" in result ? await repos.contentSync.getRun(result.runId) : undefined;
  return { result, run };
}

async function syncAuditCount(): Promise<number> {
  const rows = await db.select().from(auditLog).where(eq(auditLog.actorSubject, SYNC_ACTOR));
  return rows.length;
}

/** The latest audit row the content sync wrote for a page. */
async function lastSyncAuditFor(pageId: number) {
  const [row] = await db
    .select()
    .from(auditLog)
    .where(
      and(
        eq(auditLog.entityType, "page"),
        eq(auditLog.entityId, pageId),
        eq(auditLog.actorSubject, SYNC_ACTOR),
      ),
    )
    .orderBy(desc(auditLog.id))
    .limit(1);
  return row;
}

async function runCount(): Promise<number> {
  return (await db.select({ id: contentSyncRuns.id }).from(contentSyncRuns)).length;
}

/** The repositories, with every redirect create failing, inside transactions too. */
function failingRedirectCreates<R extends TransactionRepositories>(repositories: R): R {
  return {
    ...repositories,
    redirects: {
      ...repositories.redirects,
      create: () => Promise.reject(new Error("the redirect could not be written")),
    },
    transaction: (work) => repositories.transaction((tx) => work(failingRedirectCreates(tx))),
  };
}

async function pageBySlug(slug: string) {
  return await repos.pages.getBySlug(slug);
}

function runIdOf(result: AcceptResult): number {
  const runId = "runId" in result ? result.runId : undefined;
  if (runId === undefined) throw new Error("expected the manifest to have a run");
  return runId;
}

beforeAll(async () => {
  const created = await createMigratedTestDatabase();
  testDatabase = created;
  db = created.db;
  repos = createRepositories(created.db);
  store = new MemoryStore();
  assets = new MemoryAssets();
  const common = {
    repositories: repos,
    store,
    assets,
    logger: silentLogger,
    pollIntervalMs: 3_600_000,
  };
  development = createContentSyncService({
    ...common,
    settings: { environment: "development", allowedModes: ["apply", "reset"] },
  });
  production = createContentSyncService({
    ...common,
    // Asks for reset on production, which the service must still refuse.
    settings: { environment: "production", allowedModes: ["apply", "reset"] },
  });
});

afterAll(async () => {
  // Undefined if setting up failed, for example with no database to connect to.
  await (development as ContentSyncService | undefined)?.stop();
  await (production as ContentSyncService | undefined)?.stop();
  await testDatabase?.drop();
});

describe("a content sync", () => {
  it("creates pages with one audit row for each, as the content sync", async () => {
    const before = await syncAuditCount();
    const { result, run } = await sync([policy("annual-leave"), policy("sick-leave")]);

    expect(result.outcome).toBe("accepted");
    expect(run).toMatchObject({ status: "succeeded", pagesCreated: 2, pagesUnchanged: 0 });
    expect(await syncAuditCount()).toBe(before + 2);
    const page = await pageBySlug("annual-leave");
    expect(page).toMatchObject({ title: "Title of annual-leave", pageType: "policy" });
    const entry = await lastSyncAuditFor(page?.id ?? 0);
    expect(entry?.changeSummary).toBe(
      `Content repository: ${run?.commitSha.slice(0, 7)}: Update pages`,
    );
  });

  it("changes nothing, and writes no audit rows, when the same files are applied again", async () => {
    const before = await syncAuditCount();
    const { run } = await sync([policy("annual-leave"), policy("sick-leave")]);

    expect(run).toMatchObject({
      status: "succeeded",
      pagesCreated: 0,
      pagesUpdated: 0,
      pagesUnchanged: 2,
    });
    expect(await syncAuditCount()).toBe(before);
  });

  it("updates a changed page with one audit row", async () => {
    const before = await syncAuditCount();
    const { run } = await sync([
      policy("annual-leave", { summary: "How to book leave." }),
      policy("sick-leave"),
    ]);

    expect(run).toMatchObject({ status: "succeeded", pagesUpdated: 1, pagesUnchanged: 1 });
    expect(await syncAuditCount()).toBe(before + 1);
    expect((await pageBySlug("annual-leave"))?.summary).toBe("How to book leave.");
  });

  it("moves a renamed page and writes a redirect from its old address", async () => {
    const { run } = await sync([
      policy("annual-leave", { summary: "How to book leave." }),
      { ...policy("sick-leave"), path: "policies/sickness-absence.md" },
    ]);

    expect(run).toMatchObject({ status: "succeeded", pagesMoved: 1, pagesCreated: 0 });
    expect(await pageBySlug("sick-leave")).toBeUndefined();
    expect(await pageBySlug("sickness-absence")).toBeDefined();
    const redirects = await repos.redirects.list();
    expect(redirects).toContainEqual(
      expect.objectContaining({
        oldPath: "/policies/sick-leave",
        newPath: "/policies/sickness-absence",
      }),
    );
  });

  it("removes a page whose file was removed, and the redirects to it", async () => {
    const { run } = await sync([policy("annual-leave", { summary: "How to book leave." })]);

    expect(run).toMatchObject({ status: "succeeded", pagesRemoved: 1 });
    expect(await pageBySlug("sickness-absence")).toBeUndefined();
    const redirects = await repos.redirects.list();
    expect(redirects.filter((r) => r.newPath === "/policies/sickness-absence")).toEqual([]);
  });

  it("writes nothing when one page in the run is invalid", async () => {
    const before = await syncAuditCount();
    const { run } = await sync([
      policy("annual-leave", { summary: "Changed again." }),
      policy("brand-new"),
      { path: "policies/broken.md", text: "No front matter here.\n" },
    ]);

    expect(run?.status).toBe("failed");
    expect(run?.errorSummary).toContain("policies/broken.md");
    expect(await syncAuditCount()).toBe(before);
    expect(await pageBySlug("brand-new")).toBeUndefined();
    expect((await pageBySlug("annual-leave"))?.summary).toBe("How to book leave.");
  });

  it("writes nothing when a page names a service that doesn't exist", async () => {
    const before = await syncAuditCount();
    const guide = {
      path: "service-guides/unknown-service-guide.md",
      text: pageText({ title: "Guide", type: "service_guide", service: "no-such-service" }),
    };
    const { run } = await sync([policy("annual-leave", { summary: "How to book leave." }), guide]);

    expect(run?.status).toBe("failed");
    expect(await syncAuditCount()).toBe(before);
  });
});

describe("a run that fails part way through writing", () => {
  it("rolls back the pages it had already written", async () => {
    const failing = createContentSyncService({
      repositories: failingRedirectCreates(repos),
      store,
      assets,
      logger: silentLogger,
      pollIntervalMs: 3_600_000,
      settings: { environment: "development", allowedModes: ["apply"] },
    });
    const before = await syncAuditCount();
    // Pages are written before redirects, so this page is written and then rolled back.
    const files = [
      policy("annual-leave", { summary: "How to book leave." }),
      policy("rolled-back", { redirect_from: ["/old/rolled-back"] }),
    ];
    const result = await failing.accept(upload(files));
    await failing.processQueued();
    await failing.stop();

    const run = await repos.contentSync.getRun(runIdOf(result));
    expect(run?.status).toBe("failed");
    expect(await pageBySlug("rolled-back")).toBeUndefined();
    expect(await syncAuditCount()).toBe(before);
  });
});

describe("a reset", () => {
  it("makes the synced pages match the manifest, and leaves other data alone", async () => {
    const migration = systemActor("data_migration");
    const other = await repos.pages.create(
      {
        slug: "from-the-old-hub",
        title: "From the old Hub",
        pageType: "guidance",
        bodyMarkdown: "Old.\n",
      },
      migration,
    );
    const vendor = await repos.vendors.create(
      { slug: "example-vendor", name: "Example vendor" },
      migration,
    );
    await sync([
      policy("annual-leave", { summary: "How to book leave." }),
      policy("pull-request-page"),
    ]);
    // Changed in the database since the last run.
    const synced = await pageBySlug("annual-leave");
    await repos.pages.update(synced?.id ?? 0, { bodyMarkdown: "Changed by hand.\n" }, migration);

    const { run } = await sync([policy("annual-leave", { summary: "How to book leave." })], {
      mode: "reset",
    });

    expect(run).toMatchObject({
      status: "succeeded",
      mode: "reset",
      pagesRemoved: 1,
      pagesUpdated: 1,
    });
    expect(await pageBySlug("pull-request-page")).toBeUndefined();
    expect((await pageBySlug("annual-leave"))?.bodyMarkdown).toBe("Some text about the topic.\n");
    expect(await repos.pages.getById(other.id)).toBeDefined();
    expect(await repos.vendors.getById(vendor.id)).toBeDefined();
    const entry = await lastSyncAuditFor(synced?.id ?? 0);
    expect(entry?.changeSummary).toBe(`Content repository: reset to ${run?.commitSha.slice(0, 7)}`);
  });
});

describe("a sync that is refused", () => {
  it("refuses a token that has been used, and writes nothing more", async () => {
    const claims = upload([policy("annual-leave", { summary: "How to book leave." })]);
    expect((await development.accept(claims)).outcome).toBe("accepted");
    await development.processQueued();
    const audits = await syncAuditCount();
    const runs = await runCount();

    expect(await development.accept(claims)).toEqual({ outcome: "replayed" });
    await development.processQueued();
    expect(await syncAuditCount()).toBe(audits);
    expect(await runCount()).toBe(runs);
  });

  it("lets the Lambda try again with the same token when S3 couldn't be read", async () => {
    const claims = upload([policy("annual-leave", { summary: "How to book leave." })]);
    store.failNext = true;
    expect(await development.accept(claims)).toEqual({ outcome: "unavailable" });
    expect((await development.accept(claims)).outcome).toBe("accepted");
    await development.processQueued();
  });

  it("refuses a run older than the last one applied", async () => {
    const { result, run } = await sync([policy("annual-leave")], {
      uploadedAt: Date.UTC(2026, 0, 1),
    });
    expect(result).toMatchObject({ outcome: "refused", reason: "not_newer" });
    expect(run?.status).toBe("refused");
  });

  it("refuses a reset on production, whatever its settings say", async () => {
    const before = await syncAuditCount();
    const { result } = await sync([policy("annual-leave")], {
      environment: "production",
      mode: "reset",
    });
    expect(result).toMatchObject({ outcome: "refused", reason: "mode" });
    expect(await syncAuditCount()).toBe(before);
  });

  it("refuses a manifest for another environment's key", async () => {
    const claims = upload([policy("annual-leave")], { environment: "production" });
    expect(await development.accept(claims)).toEqual({
      outcome: "refused",
      reason: "manifest_key",
    });
  });

  it("refuses a manifest that breaks its schema, and writes nothing", async () => {
    const before = await syncAuditCount();
    const manifestText = JSON.stringify({
      version: 1,
      commit: "0".repeat(40),
      environment: "development",
      mode: "apply",
      files: [{ path: "../outside.md", sha256: "a".repeat(64), size: 1, kind: "page" }],
    });
    const { result, run } = await sync([], { manifestText });
    expect(result).toMatchObject({ outcome: "refused", reason: "manifest_invalid" });
    expect(run?.errorSummary).toMatch(/^manifest_invalid: files\.0\.path:/);
    expect(await syncAuditCount()).toBe(before);
  });

  it("refuses a manifest that isn't the one the token was signed for", async () => {
    const claims = upload([policy("annual-leave")]);
    const result = await development.accept({ ...claims, manifestSha256: "f".repeat(64) });
    expect(result).toMatchObject({ outcome: "refused", reason: "manifest_hash" });
  });

  it("fails a run whose page object doesn't match its SHA-256", async () => {
    const page = policy("tampered-page");
    const claims = upload([page]);
    // Change the object after the manifest was written, keeping its length.
    store.put(objectKey(sha256(page.text)), `${page.text.slice(0, -1)}!`);
    const result = await development.accept(claims);
    await development.processQueued();
    const run = await repos.contentSync.getRun(runIdOf(result));
    expect(run?.status).toBe("failed");
    expect(run?.errorSummary).toContain("does not match its size and SHA-256");
    expect(await pageBySlug("tampered-page")).toBeUndefined();
  });
});

describe("a run interrupted by the app stopping", () => {
  it("is marked failed the next time runs are processed", async () => {
    const stuck = await repos.contentSync.insertRun({
      environment: "development",
      commitSha: commitSha(),
      manifestKey: manifestKey("development", commitSha()),
      manifestSha256: "a".repeat(64),
      mode: "apply",
      claimedPr: null,
      sequence: uploadedAt + 500,
      status: "queued",
    });
    await repos.contentSync.claimQueued("development");

    await development.processQueued();

    const run = await repos.contentSync.getRun(stuck.id);
    expect(run).toMatchObject({ status: "failed" });
    expect(run?.errorSummary).toMatch(/^interrupted:/);
  });
});

describe("a sync with images", () => {
  const chartPath = "images/policies/chart.png";
  const chartLink = "![A chart of leave taken.](../images/policies/chart.png)";

  function chart(bytes: Buffer = imageBytes("png")): SyncFile {
    return { path: chartPath, text: bytes, kind: "image" };
  }

  it("copies an image to the assets bucket and points the page's link at it", async () => {
    const { run } = await sync([policy("leave-chart", {}, `See ${chartLink}\n`), chart()], {
      mode: "reset",
    });

    expect(run?.status).toBe("succeeded");
    expect(assets.objects.get(chartPath)).toEqual({
      body: imageBytes("png"),
      contentType: "image/png",
    });
    const body = (await pageBySlug("leave-chart"))?.bodyMarkdown ?? "";
    expect(body).toContain("![A chart of leave taken.](/content-assets/policies/chart.png)");
    expect(body).not.toContain("../images");
  });

  it("copies nothing again when the image hasn't changed", async () => {
    const writes = assets.writes;
    const { run } = await sync([policy("leave-chart", {}, `See ${chartLink}\n`), chart()]);

    expect(run).toMatchObject({ status: "succeeded", pagesUnchanged: 1 });
    expect(assets.writes).toBe(writes);
  });

  it("replaces an image whose file has changed", async () => {
    const { run } = await sync([
      policy("leave-chart", {}, `See ${chartLink}\n`),
      chart(imageBytes("png", "b")),
    ]);

    expect(run?.status).toBe("succeeded");
    expect(assets.objects.get(chartPath)?.body).toEqual(imageBytes("png", "b"));
  });

  it("copies every image again in a reset", async () => {
    const writes = assets.writes;
    await sync([policy("leave-chart", {}, `See ${chartLink}\n`), chart(imageBytes("png", "b"))], {
      mode: "reset",
    });

    expect(assets.writes).toBe(writes + 1);
  });

  it("refuses a run, and copies nothing, when a page links to an image that isn't in it", async () => {
    const writes = assets.writes;
    const { run } = await sync([
      policy("leave-chart", {}, `See ${chartLink}\n`),
      policy("missing-image", {}, "![Not there.](../images/policies/missing.png)\n"),
      chart(imageBytes("png", "c")),
    ]);

    expect(run?.status).toBe("failed");
    expect(run?.errorSummary).toContain("policies/missing-image.md: image 1");
    expect(assets.writes).toBe(writes);
    expect(await pageBySlug("missing-image")).toBeUndefined();
  });

  it("refuses a file that isn't the type its extension says", async () => {
    const writes = assets.writes;
    const { run } = await sync([
      policy("leave-chart", {}, `See ${chartLink}\n`),
      chart(Buffer.from("<script>alert(1)</script>")),
    ]);

    expect(run?.status).toBe("failed");
    expect(run?.errorSummary).toContain("the file is not the type its extension says");
    expect(assets.writes).toBe(writes);
    expect(assets.objects.get(chartPath)?.body).toEqual(imageBytes("png", "b"));
  });
});
