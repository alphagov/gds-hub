import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createRepositories,
  MATCH_END,
  MATCH_START,
  type Repositories,
} from "../../src/repositories/index.js";
import { systemActor } from "../../src/services/audit/actor.js";
import { createMigratedTestDatabase, type TestDatabase } from "./test-database.js";

// Search over records of every type. All names and words are invented.

const actor = systemActor("data_migration");
const FIRST_PAGE = { limit: 10, offset: 0 };

let testDatabase: TestDatabase | undefined;
let repos: Repositories;

async function slugsFor(
  query: string,
  options = FIRST_PAGE,
): Promise<{ total: number; slugs: string[] }> {
  const found = await repos.search.search(query, options);
  return { total: found.total, slugs: found.hits.map((hit) => hit.slug) };
}

beforeAll(async () => {
  const created = await createMigratedTestDatabase();
  testDatabase = created;
  repos = createRepositories(created.db);

  await repos.vendors.create({ slug: "heron-works", name: "Heron Works" }, actor);
  await repos.tools.create(
    {
      key: "heron-tracker",
      slug: "heron-tracker",
      name: "Heron Tracker",
      description: "Follows migrating birds.",
      engineeringOrBusinessTool: "engineering",
    },
    actor,
  );
  await repos.tools.create(
    {
      key: "bird-atlas",
      slug: "bird-atlas",
      name: "Bird Atlas",
      description: "Maps where a heron was seen.",
      engineeringOrBusinessTool: "engineering",
    },
    actor,
  );
  await repos.ownershipLevels.create(
    {
      key: "heron-managed",
      name: "Heron managed",
      definition: "Run by the heron team.",
    },
    actor,
  );
  await repos.pages.create(
    {
      slug: "heron-policy",
      title: "Wading bird policy",
      pageType: "policy",
      summary: "Rules for wading birds.",
      bodyMarkdown:
        "## Herons\n\nA heron must be [reported](https://example.com/report) when seen.",
    },
    actor,
  );
  await repos.pages.create(
    {
      slug: "about-us",
      title: "About the heron club",
      pageType: "general",
      bodyMarkdown: "The heron club meets weekly.",
    },
    actor,
  );
  await repos.pages.create(
    {
      slug: "heron-news",
      title: "Heron news",
      pageType: "whats_new",
      bodyMarkdown: "A heron was seen.",
    },
    actor,
  );
  await repos.pages.create(
    {
      slug: "feeding-guide",
      title: "Feeding guide",
      pageType: "service_guide",
      bodyMarkdown: "Offer fish. Never offer bread to a heron.",
    },
    actor,
  );
  await repos.pages.create(
    {
      slug: "pond-notes",
      title: "Pond notes",
      pageType: "guidance",
      summary: "Heron habitats in ponds.",
      bodyMarkdown: "Ponds need reeds.",
    },
    actor,
  );
});

afterAll(async () => {
  await testDatabase?.drop();
});

describe("searching", () => {
  it("ranks a title or name match above a summary match, and a summary above a body match", async () => {
    const { slugs } = await slugsFor("heron");

    // Title or name: "Heron Works", "Heron Tracker" and "Heron news" (a what's new post, which is left out below).
    // Summary: "pond-notes". Description: "bird-atlas". Body: "feeding-guide", "heron-policy".
    expect(slugs.indexOf("heron-tracker")).toBeLessThan(slugs.indexOf("pond-notes"));
    expect(slugs.indexOf("heron-works")).toBeLessThan(slugs.indexOf("pond-notes"));
    expect(slugs.indexOf("pond-notes")).toBeLessThan(slugs.indexOf("feeding-guide"));
  });

  it("finds words in the body of a page", async () => {
    const { slugs } = await slugsFor("bread");

    expect(slugs).toEqual(["feeding-guide"]);
  });

  it("finds the start of a word, so a few letters are enough", async () => {
    const { slugs } = await slugsFor("her");
    const tracker = await slugsFor("trac");

    expect(slugs).toEqual(expect.arrayContaining(["heron-tracker", "heron-works"]));
    expect(tracker.slugs).toContain("heron-tracker");
  });

  it("finds a word typed from the middle of a name", async () => {
    const { slugs } = await slugsFor("eron");

    expect(slugs).toEqual(expect.arrayContaining(["heron-tracker", "heron-works"]));
  });

  it("finds a name despite a small typing mistake", async () => {
    const { slugs } = await slugsFor("trackr");

    expect(slugs).toContain("heron-tracker");
  });

  it("matches the start of every word typed, not just the last", async () => {
    const { slugs } = await slugsFor("her trac");

    expect(slugs).toContain("heron-tracker");
    expect(slugs).not.toContain("heron-works");
  });

  it("finds other forms of a word", async () => {
    const { slugs } = await slugsFor("feeding herons");

    expect(slugs).toContain("feeding-guide");
  });

  it("finds a record of every kind that can be linked to", async () => {
    const found = await repos.search.search("heron", { limit: 50, offset: 0 });
    const kinds = [...new Set(found.hits.map((hit) => hit.entityType))].sort();

    expect(kinds).toEqual(["page", "tool", "vendor"]);
  });

  it("leaves out records that have no page to link to", async () => {
    const found = await repos.search.search("heron", { limit: 50, offset: 0 });
    const slugs = found.hits.map((hit) => hit.slug);

    // An ownership level has no read page, and neither do general and what's new pages.
    expect(slugs).not.toContain("heron-managed");
    expect(slugs).not.toContain("about-us");
    expect(slugs).not.toContain("heron-news");
    expect(found.total).toBe(found.hits.length);
  });

  it("gives a page's type, so it can be linked to the right section", async () => {
    const found = await repos.search.search("feeding", FIRST_PAGE);

    expect(found.hits[0]).toMatchObject({
      entityType: "page",
      slug: "feeding-guide",
      subtype: "service_guide",
    });
  });

  it("marks the matched words in a snippet, and nothing else", async () => {
    const found = await repos.search.search("bread", FIRST_PAGE);
    const snippet = found.hits[0]?.snippet ?? "";

    expect(snippet).toContain(`${MATCH_START}bread${MATCH_END}`);
    expect(snippet).not.toContain("<b>");
  });

  it("counts every match, and pages through them", async () => {
    const all = await repos.search.search("heron", { limit: 50, offset: 0 });
    const first = await repos.search.search("heron", { limit: 2, offset: 0 });
    const second = await repos.search.search("heron", { limit: 2, offset: 2 });

    expect(first.total).toBe(all.total);
    expect(second.total).toBe(all.total);
    expect(first.hits).toHaveLength(2);
    expect([...first.hits, ...second.hits].map((hit) => hit.slug)).toEqual(
      all.hits.slice(0, 4).map((hit) => hit.slug),
    );
  });

  it("gives no results, and the right total, past the last page", async () => {
    const found = await repos.search.search("heron", { limit: 10, offset: 500 });

    expect(found.hits).toEqual([]);
    expect(found.total).toBeGreaterThan(0);
  });

  it("finds nothing for words that are not there", async () => {
    expect(await slugsFor("quokka")).toEqual({ total: 0, slugs: [] });
  });

  it("finds nothing, rather than failing, for a query of only common words", async () => {
    expect(await slugsFor("the and of")).toEqual({ total: 0, slugs: [] });
  });

  it("is safe for any text, including the characters search engines treat as operators", async () => {
    for (const query of [
      "'; DROP TABLE pages; --",
      '"unclosed quote',
      "heron & | ! ( ) : * <->",
      "-heron",
      "heron OR bread",
      "\\",
      "%",
    ]) {
      await expect(repos.search.search(query, FIRST_PAGE), query).resolves.toBeDefined();
    }
  });

  it("supports the web search forms: quoted phrases, OR and excluding a word", async () => {
    expect((await slugsFor('"never offer bread"')).slugs).toEqual(["feeding-guide"]);
    expect((await slugsFor("bread OR reeds")).slugs.sort()).toEqual([
      "feeding-guide",
      "pond-notes",
    ]);
    expect((await slugsFor("heron -bread")).slugs).not.toContain("feeding-guide");
  });

  it("never returns contracts or suppliers, which hold commercial information", async () => {
    const tool = await repos.tools.getBySlug("heron-tracker");
    await repos.suppliers.create({ name: "Marsh Supplies", notes: "Secret heron pricing." }, actor);
    await repos.contracts.create(
      { toolId: tool?.id ?? 0, cost: "Secret heron price", licenseTerms: "Secret heron terms." },
      actor,
    );

    const found = await repos.search.search("secret", FIRST_PAGE);

    expect(found).toEqual({ total: 0, hits: [] });
  });

  it("shows a change as soon as it is saved", async () => {
    const created = await repos.pages.create(
      {
        slug: "quick-page",
        title: "Quick page",
        pageType: "guidance",
        bodyMarkdown: "Mentions the narwhal.",
      },
      actor,
    );
    expect((await slugsFor("narwhal")).slugs).toEqual(["quick-page"]);

    await repos.pages.update(created.id, { bodyMarkdown: "Mentions the walrus." }, actor, {
      expectedUpdatedAt: created.updatedAt,
    });

    expect((await slugsFor("narwhal")).slugs).toEqual([]);
    expect((await slugsFor("walrus")).slugs).toEqual(["quick-page"]);
  });
});
