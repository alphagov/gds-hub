import { describe, expect, it } from "vitest";
import type { PageDraft } from "../../../src/content-sync/front-matter.js";
import {
  filesToDownload,
  planSync,
  removalAllowance,
  SyncPlanError,
  type ExistingPage,
  type ExistingRedirect,
  type PlanFile,
  type PlanInput,
  type RemovalLimit,
} from "../../../src/content-sync/planner.js";

// Invented pages. Addresses follow the page type: policies are at /policies/<slug>.

const NO_LIMIT: RemovalLimit = { enforced: false, maxShare: 1, minimum: 0 };
const LIMIT: RemovalLimit = { enforced: true, maxShare: 0.25, minimum: 1 };

function sha(letter: string): string {
  return letter.repeat(64);
}

function file(slug: string, hash = sha("a")): PlanFile {
  return { path: `policies/${slug}.md`, sha256: hash };
}

function draft(slug: string, overrides: Partial<PageDraft> = {}): PageDraft {
  return {
    slug,
    pageType: "policy",
    title: `Title of ${slug}`,
    summary: null,
    bodyMarkdown: "Body.\n",
    ownerName: null,
    ownerContact: null,
    serviceSlug: null,
    lastReviewedAt: null,
    publishedAt: null,
    redirectFrom: [],
    ...overrides,
  };
}

/** A page in the database, the same as draft(slug) would make it. */
function page(id: number, slug: string, overrides: Partial<ExistingPage> = {}): ExistingPage {
  return {
    id,
    slug,
    pageType: "policy",
    title: `Title of ${slug}`,
    summary: null,
    bodyMarkdown: "Body.\n",
    ownerName: null,
    ownerContact: null,
    productTeamServiceId: null,
    status: "published",
    lastReviewedAt: null,
    publishedAt: null,
    ...overrides,
  };
}

function input(overrides: Partial<PlanInput>): PlanInput {
  return {
    mode: "apply",
    files: [],
    previous: new Map(),
    drafts: new Map(),
    pages: [],
    redirects: [],
    serviceIds: new Map(),
    removalLimit: LIMIT,
    ...overrides,
  };
}

function drafts(...entries: PageDraft[]): Map<string, PageDraft> {
  return new Map(entries.map((entry) => [`policies/${entry.slug}.md`, entry]));
}

describe("filesToDownload", () => {
  const files = [file("same"), file("changed", sha("b")), file("new"), file("deleted-in-db")];
  const previous = new Map([
    ["policies/same.md", sha("a")],
    ["policies/changed.md", sha("a")],
    ["policies/deleted-in-db.md", sha("a")],
  ]);
  const inDatabase = new Set(["same", "changed"]);

  it("downloads only files that changed since the last run, or whose page has gone", () => {
    expect(filesToDownload("apply", files, previous, inDatabase).map((f) => f.path)).toEqual([
      "policies/changed.md",
      "policies/new.md",
      "policies/deleted-in-db.md",
    ]);
  });

  it("downloads every file for a reset", () => {
    expect(filesToDownload("reset", files, previous, inDatabase)).toHaveLength(4);
  });
});

describe("planSync", () => {
  it("creates a page for a new file", () => {
    const plan = planSync(input({ files: [file("leave")], drafts: drafts(draft("leave")) }));
    expect(plan.creates).toEqual([
      expect.objectContaining({ slug: "leave", status: "published", publishedAt: null }),
    ]);
    expect(plan.updates).toEqual([]);
    expect(plan.appliedFiles).toEqual([file("leave")]);
  });

  it("counts a file the last run applied, and didn't need downloading, as unchanged", () => {
    const plan = planSync(
      input({
        files: [file("leave")],
        previous: new Map([["policies/leave.md", sha("a")]]),
        pages: [page(1, "leave")],
      }),
    );
    expect(plan).toMatchObject({ creates: [], updates: [], removals: [], unchanged: 1 });
  });

  it("changes only the fields that differ", () => {
    const plan = planSync(
      input({
        files: [file("leave", sha("b"))],
        previous: new Map([["policies/leave.md", sha("a")]]),
        drafts: drafts(draft("leave", { title: "New title", publishedAt: "2025-01-15" })),
        pages: [page(1, "leave")],
      }),
    );
    expect(plan.updates).toEqual([
      {
        pageId: 1,
        changes: { title: "New title", publishedAt: new Date("2025-01-15T00:00:00Z") },
        moved: false,
      },
    ]);
  });

  it("counts a page moved to another folder as moved, with a redirect", () => {
    const plan = planSync(
      input({
        files: [{ path: "guidance/leave.md", sha256: sha("b") }],
        previous: new Map([["policies/leave.md", sha("a")]]),
        drafts: new Map([["guidance/leave.md", { ...draft("leave"), pageType: "guidance" }]]),
        pages: [page(1, "leave")],
      }),
    );
    expect(plan.updates).toEqual([{ pageId: 1, changes: { pageType: "guidance" }, moved: true }]);
    expect(plan.redirects).toEqual([
      { kind: "create", oldPath: "/policies/leave", newPath: "/guidance/leave" },
    ]);
  });

  it("takes over a page already in the database with the file's slug", () => {
    const plan = planSync(
      input({
        files: [file("leave")],
        drafts: drafts(draft("leave", { bodyMarkdown: "New body.\n" })),
        pages: [page(7, "leave")],
      }),
    );
    expect(plan.creates).toEqual([]);
    expect(plan.updates).toEqual([
      { pageId: 7, changes: { bodyMarkdown: "New body.\n" }, moved: false },
    ]);
  });

  it("moves a page whose file was renamed, with a redirect from its old address", () => {
    const plan = planSync(
      input({
        files: [file("holiday")],
        previous: new Map([["policies/leave.md", sha("a")]]),
        drafts: drafts(draft("holiday")),
        pages: [page(1, "leave")],
      }),
    );
    expect(plan.creates).toEqual([]);
    expect(plan.removals).toEqual([]);
    expect(plan.updates).toEqual([
      {
        pageId: 1,
        changes: { slug: "holiday", title: "Title of holiday" },
        moved: true,
      },
    ]);
    expect(plan.redirects).toEqual([
      { kind: "create", oldPath: "/policies/leave", newPath: "/policies/holiday" },
    ]);
  });

  it("moves a renamed and changed page when the new file redirects from the old address", () => {
    const plan = planSync(
      input({
        files: [file("holiday", sha("b"))],
        previous: new Map([["policies/leave.md", sha("a")]]),
        drafts: drafts(draft("holiday", { redirectFrom: ["/policies/leave"] })),
        pages: [page(1, "leave")],
      }),
    );
    expect(plan.updates).toEqual([expect.objectContaining({ pageId: 1, moved: true })]);
    expect(plan.redirects).toEqual([
      { kind: "create", oldPath: "/policies/leave", newPath: "/policies/holiday" },
    ]);
  });

  it("removes a page whose file is gone, but never one the content repository doesn't own", () => {
    const plan = planSync(
      input({
        files: [file("kept")],
        previous: new Map([
          ["policies/kept.md", sha("a")],
          ["policies/gone.md", sha("b")],
        ]),
        pages: [page(1, "kept"), page(2, "gone"), page(3, "from-the-old-hub")],
        removalLimit: NO_LIMIT,
      }),
    );
    expect(plan.removals).toEqual([{ pageId: 2, slug: "gone" }]);
  });

  it("refuses to remove more pages than the limit allows, unless it isn't enforced", () => {
    const owned = ["a", "b", "c", "d"];
    const base = input({
      files: [],
      previous: new Map(owned.map((slug) => [`policies/${slug}.md`, sha("a")])),
      pages: owned.map((slug, index) => page(index + 1, slug)),
    });
    expect(() => planSync(base)).toThrow(SyncPlanError);
    expect(planSync({ ...base, removalLimit: NO_LIMIT }).removals).toHaveLength(4);
  });

  it("refuses a reset when a file wasn't downloaded", () => {
    expect(() =>
      planSync(
        input({
          mode: "reset",
          files: [file("leave")],
          previous: new Map([["policies/leave.md", sha("a")]]),
          pages: [page(1, "leave")],
        }),
      ),
    ).toThrow("policies/leave.md was not downloaded");
  });

  it("puts back a page changed in the database since the last run, on a reset", () => {
    const plan = planSync(
      input({
        mode: "reset",
        files: [file("leave")],
        previous: new Map([["policies/leave.md", sha("a")]]),
        drafts: drafts(draft("leave")),
        pages: [page(1, "leave", { bodyMarkdown: "Edited in the database.\n" })],
      }),
    );
    expect(plan.updates).toEqual([
      { pageId: 1, changes: { bodyMarkdown: "Body.\n" }, moved: false },
    ]);
  });

  it("links a service guide to its service, and refuses a service that doesn't exist", () => {
    const guide: PageDraft = {
      ...draft("quickstart"),
      pageType: "service_guide",
      serviceSlug: "mapping",
    };
    const files = [{ path: "service-guides/quickstart.md", sha256: sha("a") }];
    const guideDrafts = new Map([["service-guides/quickstart.md", guide]]);
    const plan = planSync(
      input({ files, drafts: guideDrafts, serviceIds: new Map([["mapping", 42]]) }),
    );
    expect(plan.creates[0]?.productTeamServiceId).toBe(42);
    expect(() => planSync(input({ files, drafts: guideDrafts }))).toThrow(
      "front matter service: there is no service with that slug",
    );
  });

  it("points an existing redirect to a moved page at its new address", () => {
    const redirects: ExistingRedirect[] = [
      { id: 9, oldPath: "/old/leave", newPath: "/policies/leave" },
    ];
    const plan = planSync(
      input({
        files: [file("holiday")],
        previous: new Map([["policies/leave.md", sha("a")]]),
        drafts: drafts(draft("holiday")),
        pages: [page(1, "leave")],
        redirects,
      }),
    );
    expect(plan.redirects).toContainEqual({ kind: "update", id: 9, newPath: "/policies/holiday" });
  });

  it("removes a redirect from an address a page now has, so a move back can't loop", () => {
    // Moved from leave to holiday earlier, now renamed back to leave.
    const redirects: ExistingRedirect[] = [
      { id: 9, oldPath: "/policies/leave", newPath: "/policies/holiday" },
    ];
    const plan = planSync(
      input({
        files: [file("leave")],
        previous: new Map([["policies/holiday.md", sha("a")]]),
        drafts: drafts(draft("leave")),
        pages: [page(1, "holiday")],
        redirects,
      }),
    );
    expect(plan.redirects).toEqual([
      { kind: "create", oldPath: "/policies/holiday", newPath: "/policies/leave" },
      { kind: "remove", id: 9 },
    ]);
  });

  it("removes a redirect to a page that is removed", () => {
    const redirects: ExistingRedirect[] = [
      { id: 9, oldPath: "/policies/holiday", newPath: "/policies/leave" },
    ];
    const plan = planSync(
      input({
        files: [],
        previous: new Map([["policies/leave.md", sha("a")]]),
        pages: [page(1, "leave")],
        redirects,
        removalLimit: NO_LIMIT,
      }),
    );
    expect(plan.redirects).toEqual([{ kind: "remove", id: 9 }]);
  });

  it("refuses two pages redirecting from the same address", () => {
    expect(() =>
      planSync(
        input({
          files: [file("one"), file("two")],
          drafts: drafts(
            draft("one", { redirectFrom: ["/old/page"] }),
            draft("two", { redirectFrom: ["/old/page"] }),
          ),
        }),
      ),
    ).toThrow("two pages redirect from /old/page");
  });
});

describe("removalAllowance", () => {
  it("allows a share of the owned pages, and never fewer than the minimum", () => {
    expect(removalAllowance({ enforced: true, maxShare: 0.25, minimum: 5 }, 100)).toBe(25);
    expect(removalAllowance({ enforced: true, maxShare: 0.25, minimum: 5 }, 8)).toBe(5);
    expect(removalAllowance(NO_LIMIT, 8)).toBe(Number.POSITIVE_INFINITY);
  });
});
