import { newPagePath } from "../migration/hub-structure.js";
import type { PageType } from "../validation/catalogue.js";
import type { PageDraft } from "./front-matter.js";
import { pageFileTarget, type ContentSyncMode } from "./manifest.js";

// Works out what a sync changes, by comparing the pages in a manifest with the
// pages and redirects in the database. A pure function, so it can be tested
// without a database or S3; the service applies the plan in one transaction.
//
// Only pages the content repository owns are ever removed or moved: those in
// the last run that succeeded. A page in the manifest whose slug is already in
// the database is taken over and updated in place, so the first sync after the
// pages are exported changes nothing it doesn't need to.

/** A page file in the manifest. */
export interface PlanFile {
  readonly path: string;
  readonly sha256: string;
}

/** The fields of a page the content repository controls. */
export interface SyncedPageValues {
  readonly slug: string;
  readonly title: string;
  readonly pageType: PageType;
  readonly summary: string | null;
  readonly bodyMarkdown: string;
  readonly ownerName: string | null;
  readonly ownerContact: string | null;
  readonly productTeamServiceId: number | null;
  readonly status: "published";
  readonly lastReviewedAt: string | null;
  readonly publishedAt: Date | null;
}

/**
 * A page as it is in the database, with the fields the plan compares. Its
 * status may be anything the database holds; the sync always writes "published".
 */
export type ExistingPage = Omit<SyncedPageValues, "status"> & {
  readonly id: number;
  readonly status: string;
};

export interface ExistingRedirect {
  readonly id: number;
  readonly oldPath: string;
  readonly newPath: string;
}

export interface RemovalLimit {
  /** False only for a reset on an environment that allows one. */
  readonly enforced: boolean;
  /** The share of the owned pages one run may remove, from 0 to 1. */
  readonly maxShare: number;
  /** A run may always remove this many, however few pages there are. */
  readonly minimum: number;
}

export interface PlanInput {
  readonly mode: ContentSyncMode;
  /** The page files in the manifest. Images aren't planned here. */
  readonly files: readonly PlanFile[];
  /** The page files the last successful run applied: path to SHA-256. */
  readonly previous: ReadonlyMap<string, string>;
  /** The page files that were downloaded and read, by path. */
  readonly drafts: ReadonlyMap<string, PageDraft>;
  readonly pages: readonly ExistingPage[];
  readonly redirects: readonly ExistingRedirect[];
  /** Service IDs by slug, for service guides. */
  readonly serviceIds: ReadonlyMap<string, number>;
  readonly removalLimit: RemovalLimit;
}

export interface PageUpdate {
  readonly pageId: number;
  /** Only the fields that change. */
  readonly changes: Partial<SyncedPageValues>;
  /** True when the slug changes: a page renamed in the content repository. */
  readonly moved: boolean;
}

export type RedirectWrite =
  | { readonly kind: "create"; readonly oldPath: string; readonly newPath: string }
  | { readonly kind: "update"; readonly id: number; readonly newPath: string };

export interface SyncPlan {
  readonly creates: readonly SyncedPageValues[];
  readonly updates: readonly PageUpdate[];
  readonly removals: readonly { readonly pageId: number; readonly slug: string }[];
  readonly redirects: readonly RedirectWrite[];
  readonly unchanged: number;
  /** What the next run compares with. */
  readonly appliedFiles: readonly PlanFile[];
}

/** A plan that can't be applied. The message is safe to log and store. */
export class SyncPlanError extends Error {
  override readonly name = "SyncPlanError";
}

const COMPARED_FIELDS = [
  "slug",
  "title",
  "pageType",
  "summary",
  "bodyMarkdown",
  "ownerName",
  "ownerContact",
  "productTeamServiceId",
  "status",
  "lastReviewedAt",
  "publishedAt",
] as const satisfies readonly (keyof SyncedPageValues)[];

/** Where a page is on the site. */
export function pageAddress(page: { readonly pageType: PageType; readonly slug: string }): string {
  return newPagePath(page.pageType, page.slug);
}

function slugOf(path: string): string {
  const target = pageFileTarget(path);
  if (target === undefined) throw new SyncPlanError(`${path} is not a page file`);
  return target.slug;
}

/**
 * The page files that must be downloaded: any that the last run didn't apply
 * at the same SHA-256, or whose page is no longer in the database.
 */
export function filesToDownload(
  files: readonly PlanFile[],
  previous: ReadonlyMap<string, string>,
  existingSlugs: ReadonlySet<string>,
): PlanFile[] {
  return files.filter(
    (file) => previous.get(file.path) !== file.sha256 || !existingSlugs.has(slugOf(file.path)),
  );
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  return a === b;
}

function changesBetween(
  existing: ExistingPage,
  values: SyncedPageValues,
): Partial<SyncedPageValues> {
  const changes: Record<string, unknown> = {};
  for (const field of COMPARED_FIELDS) {
    if (!sameValue(existing[field], values[field])) changes[field] = values[field];
  }
  return changes as Partial<SyncedPageValues>;
}

function valuesFor(
  draft: PageDraft,
  path: string,
  serviceIds: ReadonlyMap<string, number>,
): SyncedPageValues {
  let productTeamServiceId: number | null = null;
  if (draft.serviceSlug !== null) {
    const id = serviceIds.get(draft.serviceSlug);
    if (id === undefined) {
      throw new SyncPlanError(`${path}: front matter service: there is no service with that slug`);
    }
    productTeamServiceId = id;
  }
  return {
    slug: draft.slug,
    title: draft.title,
    pageType: draft.pageType,
    summary: draft.summary,
    bodyMarkdown: draft.bodyMarkdown,
    ownerName: draft.ownerName,
    ownerContact: draft.ownerContact,
    productTeamServiceId,
    status: "published",
    lastReviewedAt: draft.lastReviewedAt,
    publishedAt: draft.publishedAt === null ? null : new Date(`${draft.publishedAt}T00:00:00Z`),
  };
}

/** The most pages one run may remove. */
export function removalAllowance(limit: RemovalLimit, ownedPages: number): number {
  if (!limit.enforced) return Number.POSITIVE_INFINITY;
  return Math.max(limit.minimum, Math.floor(limit.maxShare * ownedPages));
}

/** Works out what a sync changes. Throws SyncPlanError if it can't be applied. */
export function planSync(input: PlanInput): SyncPlan {
  const pagesBySlug = new Map(input.pages.map((page) => [page.slug, page]));
  const manifestPaths = new Set(input.files.map((file) => file.path));
  const manifestSlugs = new Set(input.files.map((file) => slugOf(file.path)));

  const updates: PageUpdate[] = [];
  const pending: { readonly file: PlanFile; readonly values: SyncedPageValues }[] = [];
  /** Old address to new, for pages whose address changes. */
  const moves = new Map<string, string>();
  const wantedRedirects: { readonly oldPath: string; readonly newPath: string }[] = [];
  let unchanged = 0;

  for (const file of input.files) {
    const draft = input.drafts.get(file.path);
    const existing = pagesBySlug.get(slugOf(file.path));
    if (draft === undefined) {
      // Not downloaded, so the last run applied it at this SHA-256.
      if (existing === undefined) throw new SyncPlanError(`${file.path} was not downloaded`);
      unchanged += 1;
      continue;
    }
    const values = valuesFor(draft, file.path, input.serviceIds);
    for (const oldPath of draft.redirectFrom) {
      wantedRedirects.push({ oldPath, newPath: pageAddress(values) });
    }
    if (existing === undefined) {
      pending.push({ file, values });
      continue;
    }
    const changes = changesBetween(existing, values);
    if (Object.keys(changes).length === 0) {
      unchanged += 1;
      continue;
    }
    updates.push({ pageId: existing.id, changes, moved: false });
    const oldAddress = pageAddress(existing);
    if (oldAddress !== pageAddress(values)) moves.set(oldAddress, pageAddress(values));
  }

  // Pages the last run applied whose files are gone. Each is moved, if a new
  // file is the same file renamed or redirects from it, or removed.
  const gone: { readonly sha256: string; readonly page: ExistingPage }[] = [];
  for (const [path, sha256] of input.previous) {
    if (manifestPaths.has(path)) continue;
    const slug = slugOf(path);
    if (manifestSlugs.has(slug)) continue;
    const page = pagesBySlug.get(slug);
    if (page !== undefined) gone.push({ sha256, page });
  }

  const creates: SyncedPageValues[] = [];
  for (const { file, values } of pending) {
    const index = gone.findIndex(
      ({ sha256, page }) =>
        sha256 === file.sha256 ||
        (input.drafts.get(file.path)?.redirectFrom.includes(pageAddress(page)) ?? false),
    );
    const [match] = index === -1 ? [] : gone.splice(index, 1);
    if (match === undefined) {
      creates.push(values);
      continue;
    }
    updates.push({
      pageId: match.page.id,
      changes: changesBetween(match.page, values),
      moved: true,
    });
    moves.set(pageAddress(match.page), pageAddress(values));
  }

  const removals = gone.map(({ page }) => ({ pageId: page.id, slug: page.slug }));
  const owned = [...input.previous.keys()].filter((path) =>
    pagesBySlug.has(slugOf(path)),
  ).length;
  if (removals.length > removalAllowance(input.removalLimit, owned)) {
    throw new SyncPlanError(
      `the sync would remove ${removals.length} pages, more than one run may remove`,
    );
  }

  for (const [oldPath, newPath] of moves) wantedRedirects.push({ oldPath, newPath });

  return {
    creates,
    updates,
    removals,
    redirects: planRedirects(wantedRedirects, moves, input.redirects),
    unchanged,
    appliedFiles: input.files.map(({ path, sha256 }) => ({ path, sha256 })),
  };
}

/**
 * The redirect writes for the addresses that should now go somewhere new.
 * Existing redirects to a page that moved are pointed at its new address, so
 * no redirect leads to another.
 */
function planRedirects(
  wanted: readonly { readonly oldPath: string; readonly newPath: string }[],
  moves: ReadonlyMap<string, string>,
  existing: readonly ExistingRedirect[],
): RedirectWrite[] {
  const targets = new Map<string, string>();
  for (const { oldPath, newPath } of wanted) {
    const final = moves.get(newPath) ?? newPath;
    if (oldPath === final) continue;
    const already = targets.get(oldPath);
    if (already !== undefined && already !== final) {
      throw new SyncPlanError(`two pages redirect from ${oldPath.slice(0, 200)}`);
    }
    targets.set(oldPath, final);
  }

  const byOldPath = new Map(existing.map((redirect) => [redirect.oldPath, redirect]));
  const writes: RedirectWrite[] = [];
  for (const [oldPath, newPath] of targets) {
    const current = byOldPath.get(oldPath);
    if (current === undefined) writes.push({ kind: "create", oldPath, newPath });
    else if (current.newPath !== newPath) writes.push({ kind: "update", id: current.id, newPath });
  }
  for (const redirect of existing) {
    if (targets.has(redirect.oldPath)) continue;
    const moved = moves.get(redirect.newPath);
    if (moved !== undefined && moved !== redirect.oldPath) {
      writes.push({ kind: "update", id: redirect.id, newPath: moved });
    }
  }
  return writes;
}
