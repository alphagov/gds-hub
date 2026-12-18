import { describe, expect, it } from "vitest";
import { hasRawHtml, parsePageFile } from "../../../src/content-sync/front-matter.js";
import { pageFileTarget, type PageFileTarget } from "../../../src/content-sync/manifest.js";
import { pageText } from "./fixtures.js";

function target(path: string): PageFileTarget {
  const found = pageFileTarget(path);
  if (found === undefined) throw new Error(`${path} is not a page file`);
  return found;
}

const POLICY = target("policies/annual-leave.md");

function issuesFor(text: string, where = POLICY): readonly string[] {
  const result = parsePageFile(text, where);
  if (result.ok) throw new Error("expected the page to be refused");
  return result.issues;
}

describe("parsePageFile", () => {
  it("reads the front matter and body, with the slug from the file name", () => {
    const text = pageText(
      {
        title: "Annual leave",
        type: "policy",
        summary: "How to book leave.",
        owner: "People team",
        owner_contact: "people@example.com",
        last_reviewed: "2026-11-02",
        published: "2025-01-15",
        redirect_from: ["/old/leave", "/old/leave"],
      },
      "## Booking\r\n\r\nAsk your manager.\r\n",
    );
    expect(parsePageFile(text, POLICY)).toEqual({
      ok: true,
      draft: {
        slug: "annual-leave",
        pageType: "policy",
        title: "Annual leave",
        summary: "How to book leave.",
        bodyMarkdown: "## Booking\n\nAsk your manager.\n",
        ownerName: "People team",
        ownerContact: "people@example.com",
        serviceSlug: null,
        lastReviewedAt: "2026-11-02",
        publishedAt: "2025-01-15",
        redirectFrom: ["/old/leave"],
      },
    });
  });

  it("treats blank optional fields as empty", () => {
    const result = parsePageFile(pageText({ title: "Leave", type: "policy", owner: " " }), POLICY);
    expect(result.ok && result.draft.ownerName).toBeNull();
  });

  it("refuses a page without front matter, or with front matter that isn't YAML", () => {
    expect(issuesFor("# Just a heading\n")).toEqual([
      "the page must start with front matter between --- lines",
    ]);
    expect(issuesFor("---\ntitle: [unclosed\n---\nBody\n")).toEqual([
      "the front matter is not valid YAML",
    ]);
  });

  it("refuses YAML tags and repeated keys", () => {
    expect(issuesFor("---\ntitle: !!js/function 'x'\ntype: policy\n---\n")).toEqual([
      "the front matter is not valid YAML",
    ]);
    expect(issuesFor("---\ntitle: A\ntitle: B\ntype: policy\n---\n")).toEqual([
      "the front matter is not valid YAML",
    ]);
  });

  it("refuses fields it doesn't know and a missing title", () => {
    expect(issuesFor(pageText({ title: "Leave", type: "policy", colour: "red" }))[0]).toMatch(
      /^front matter/,
    );
    expect(issuesFor(pageText({ type: "policy" }))[0]).toMatch(/^front matter title:/);
  });

  it("refuses a type that doesn't match the folder", () => {
    expect(issuesFor(pageText({ title: "Leave", type: "guidance" }))).toEqual([
      "front matter type: must be policy for the policies folder",
    ]);
  });

  it("refuses a service on anything but a service guide", () => {
    expect(issuesFor(pageText({ title: "Leave", type: "policy", service: "mapping" }))).toEqual([
      "front matter service: only a service guide can have one",
    ]);
    const guide = target("service-guides/mapping-quickstart.md");
    const result = parsePageFile(
      pageText({ title: "Quickstart", type: "service_guide", service: "mapping" }),
      guide,
    );
    expect(result.ok && result.draft.serviceSlug).toBe("mapping");
  });

  it("refuses dates that aren't calendar dates, and redirects from other sites", () => {
    expect(
      issuesFor(pageText({ title: "Leave", type: "policy", published: "2026-02-30" }))[0],
    ).toMatch(/^front matter published:/);
    expect(
      issuesFor(
        pageText({ title: "Leave", type: "policy", redirect_from: ["https://x.test/a"] }),
      )[0],
    ).toMatch(/^front matter redirect_from/);
  });

  it("refuses a page with raw HTML", () => {
    const text = pageText({ title: "Leave", type: "policy" }, "Hello <script>alert(1)</script>\n");
    expect(issuesFor(text)).toEqual(["the page has raw HTML, which is not allowed"]);
  });
});

describe("a page with a NUL character", () => {
  it("is refused, because the database can't store it", () => {
    const text = pageText({ title: "Leave", type: "policy" }, "Before\u0000after\n");
    expect(issuesFor(text)).toEqual(["the page has a NUL character, which is not allowed"]);
  });
});

describe("hasRawHtml", () => {
  it("finds HTML blocks and inline tags, but not HTML shown as code", () => {
    expect(hasRawHtml("<div>block</div>\n")).toBe(true);
    expect(hasRawHtml("Some <b>bold</b> text")).toBe(true);
    expect(hasRawHtml("Use `<b>` for bold.\n\n```\n<div></div>\n```\n")).toBe(false);
  });
});
