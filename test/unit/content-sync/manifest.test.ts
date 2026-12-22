import { describe, expect, it } from "vitest";
import {
  isImagePath,
  MAX_MANIFEST_BYTES,
  MAX_MANIFEST_FILES,
  MAX_MANIFEST_PAGE_BYTES,
  MAX_PAGE_BYTES,
  pageFileTarget,
  parseManifest,
  tidySubject,
} from "../../../src/content-sync/manifest.js";
import { commitSha } from "./fixtures.js";

const SHA = "a".repeat(64);

function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    commit: "c".repeat(40),
    environment: "development",
    mode: "apply",
    files: [{ path: "policies/leave.md", sha256: SHA, size: 100, kind: "page" }],
    ...overrides,
  };
}

function issuesFor(value: unknown): readonly string[] {
  const result = parseManifest(JSON.stringify(value));
  if (result.ok) throw new Error("expected the manifest to be refused");
  return result.issues;
}

describe("parseManifest", () => {
  it("reads a manifest that follows the schema", () => {
    const commit = commitSha();
    const result = parseManifest(
      JSON.stringify(manifest({ commit, pr: 12, subject: "Add the leave policy" })),
    );
    expect(result).toEqual({
      ok: true,
      manifest: {
        version: 1,
        commit,
        environment: "development",
        mode: "apply",
        pr: 12,
        subject: "Add the leave policy",
        files: [{ path: "policies/leave.md", sha256: SHA, size: 100, kind: "page" }],
      },
    });
  });

  it("refuses text that isn't JSON, or is larger than the limit", () => {
    expect(parseManifest("{")).toEqual({ ok: false, issues: ["the manifest is not JSON"] });
    expect(parseManifest(" ".repeat(MAX_MANIFEST_BYTES + 1)).ok).toBe(false);
  });

  it("refuses fields it doesn't know, at any level", () => {
    expect(issuesFor(manifest({ extra: true })).length).toBeGreaterThan(0);
    const files = [{ path: "policies/leave.md", sha256: SHA, size: 1, kind: "page", owner: "x" }];
    expect(issuesFor(manifest({ files })).length).toBeGreaterThan(0);
  });

  it("refuses page paths outside the section folders, or that try to leave them", () => {
    for (const path of [
      "../policies/leave.md",
      "policies/../leave.md",
      "/policies/leave.md",
      "policies\\leave.md",
      "secrets/leave.md",
      "policies/Leave.md",
      "policies/sub/leave.md",
      "policies/leave.txt",
    ]) {
      const files = [{ path, sha256: SHA, size: 1, kind: "page" }];
      expect(issuesFor(manifest({ files }))[0]).toMatch(/^files\.0\.path:/);
    }
  });

  it("refuses image paths outside the image folders, and SVG images", () => {
    for (const path of ["images/policies/../x.png", "policies/x.png", "images/policies/x.svg"]) {
      const files = [{ path, sha256: SHA, size: 1, kind: "image" }];
      expect(issuesFor(manifest({ files }))[0]).toMatch(/^files\.0\.path:/);
    }
  });

  it("refuses the same path twice, even in another case, and the same slug in two folders", () => {
    const twice = [
      { path: "images/policies/a.png", sha256: SHA, size: 1, kind: "image" },
      { path: "images/policies/A.png", sha256: SHA, size: 1, kind: "image" },
    ];
    expect(issuesFor(manifest({ files: twice }))).toEqual(["files.1.path: is listed twice"]);
    const sameSlug = [
      { path: "policies/leave.md", sha256: SHA, size: 1, kind: "page" },
      { path: "guidance/leave.md", sha256: SHA, size: 1, kind: "page" },
    ];
    expect(issuesFor(manifest({ files: sameSlug }))).toEqual([
      "files.1.path: has the same file name as a page in another folder",
    ]);
  });

  it("refuses files, pages and manifests over their limits", () => {
    const big = [
      { path: "policies/leave.md", sha256: SHA, size: MAX_PAGE_BYTES + 1, kind: "page" },
    ];
    expect(issuesFor(manifest({ files: big }))[0]).toMatch(/^files\.0\.size:/);

    const pages = Math.ceil(MAX_MANIFEST_PAGE_BYTES / MAX_PAGE_BYTES) + 1;
    const many = Array.from({ length: pages }, (_, index) => ({
      path: `policies/page-${index}.md`,
      sha256: SHA,
      size: MAX_PAGE_BYTES,
      kind: "page",
    }));
    expect(issuesFor(manifest({ files: many }))).toContain(
      `files: the pages must add up to at most ${MAX_MANIFEST_PAGE_BYTES} bytes`,
    );

    const tooMany = Array.from({ length: MAX_MANIFEST_FILES + 1 }, (_, index) => ({
      path: `policies/page-${index}.md`,
      sha256: SHA,
      size: 1,
      kind: "page",
    }));
    expect(issuesFor(manifest({ files: tooMany })).length).toBeGreaterThan(0);
  });

  it("refuses an unknown mode, environment or version, and a short commit", () => {
    expect(issuesFor(manifest({ mode: "delete" }))[0]).toMatch(/^mode:/);
    expect(issuesFor(manifest({ environment: "staging" }))[0]).toMatch(/^environment:/);
    expect(issuesFor(manifest({ version: 2 }))[0]).toMatch(/^version:/);
    expect(issuesFor(manifest({ commit: "abc1234" }))[0]).toMatch(/^commit:/);
  });

  it("names the field broken, never its value", () => {
    const files = [{ path: "secret-looking-value/x.md", sha256: SHA, size: 1, kind: "page" }];
    for (const issue of issuesFor(manifest({ files }))) {
      expect(issue).not.toContain("secret-looking-value");
    }
  });
});

describe("pageFileTarget", () => {
  it("gives the page type from the folder and the slug from the file name", () => {
    expect(pageFileTarget("service-guides/mapping-quickstart.md")).toEqual({
      folder: "service-guides",
      pageType: "service_guide",
      slug: "mapping-quickstart",
    });
  });

  it("gives nothing for a path that isn't a page's", () => {
    expect(pageFileTarget("policies/leave.png")).toBeUndefined();
    expect(pageFileTarget("constructor/leave.md")).toBeUndefined();
  });
});

describe("isImagePath", () => {
  it("accepts images in subfolders of a section's image folder", () => {
    expect(isImagePath("images/guidance/maps/legend.PNG")).toBe(true);
  });
});

describe("tidySubject", () => {
  it("keeps the first line, without control characters, and cuts it to length", () => {
    expect(tidySubject("Fix typo\u202e in   leave\npolicy body")).toBe("Fix typo in leave");
    expect(tidySubject("x".repeat(300))).toHaveLength(200);
  });
});
