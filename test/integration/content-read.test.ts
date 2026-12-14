import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRepositories, type Repositories } from "../../src/repositories/index.js";
import { systemActor } from "../../src/services/audit/actor.js";
import { createMigratedTestDatabase, type TestDatabase } from "./test-database.js";

// Pages of every type, owned by two teams. All values are invented.

const actor = systemActor("data_migration");

let testDatabase: TestDatabase | undefined;
let repos: Repositories;
const ids = { alpha: 0, beta: 0 };

async function page(
  slug: string,
  pageType: "policy" | "guidance" | "service_guide" | "general" | "whats_new",
  extra: { team?: number; title?: string } = {},
): Promise<void> {
  await repos.pages.create(
    {
      slug,
      title: extra.title ?? slug,
      pageType,
      bodyMarkdown: "Body.",
      ownerName: "Someone",
      productTeamServiceId: extra.team ?? null,
    },
    actor,
  );
}

beforeAll(async () => {
  const created = await createMigratedTestDatabase();
  testDatabase = created;
  repos = createRepositories(created.db);
  ids.alpha = (
    await repos.productTeamServices.create({ key: "alpha", slug: "alpha", name: "Alpha" }, actor)
  ).id;
  ids.beta = (
    await repos.productTeamServices.create({ key: "beta", slug: "beta", name: "Beta" }, actor)
  ).id;

  await page("zebra-policy", "policy", { title: "Zebra policy" });
  await page("apple-policy", "policy", { title: "Apple policy" });
  await page("general-advice", "guidance", { title: "General advice" });
  await page("alpha-guide", "service_guide", { team: ids.alpha, title: "Alpha guide" });
  await page("beta-guide", "service_guide", { team: ids.beta });
  await page("about", "general");
  await page("news", "whats_new");
});

afterAll(async () => {
  await testDatabase?.drop();
});

describe("the content read repository", () => {
  it("lists pages of the given types, in title order", async () => {
    const policies = await repos.content.listPages(["policy"]);

    expect(policies.map((p) => p.slug)).toEqual(["apple-policy", "zebra-policy"]);
  });

  it("lists more than one type together", async () => {
    const guidance = await repos.content.listPages(["guidance", "service_guide"]);

    expect(guidance.map((p) => p.slug).sort()).toEqual([
      "alpha-guide",
      "beta-guide",
      "general-advice",
    ]);
  });

  it("ignores the stored status, so a page marked as a draft is still listed and found", async () => {
    await repos.pages.create(
      {
        slug: "old-draft-policy",
        title: "Old draft policy",
        pageType: "policy",
        bodyMarkdown: "Body.",
        status: "draft",
      },
      actor,
    );

    const policies = await repos.content.listPages(["policy"]);

    expect(policies.map((p) => p.slug)).toContain("old-draft-policy");
    expect(await repos.content.findPage("old-draft-policy", ["policy"])).toBeDefined();
  });

  it("finds a page of the right type, with the team that owns it", async () => {
    const found = await repos.content.findPage("alpha-guide", ["guidance", "service_guide"]);

    expect(found?.page.title).toBe("Alpha guide");
    expect(found?.productTeamService).toMatchObject({ slug: "alpha", name: "Alpha" });
  });

  it("gives no owning team to a page that has none", async () => {
    const found = await repos.content.findPage("apple-policy", ["policy"]);

    expect(found?.productTeamService).toBeNull();
  });

  it("does not find a page of another type or an unknown slug", async () => {
    expect(await repos.content.findPage("apple-policy", ["guidance"])).toBeUndefined();
    expect(await repos.content.findPage("no-such-page", ["policy"])).toBeUndefined();
  });

  it("lists only a team's own service guides", async () => {
    const guides = await repos.content.listServiceGuides(ids.alpha);

    expect(guides.map((p) => p.slug)).toEqual(["alpha-guide"]);
  });

  it("shows only the latest content of a page and keeps each earlier version in the audit log", async () => {
    const created = await repos.pages.create(
      {
        slug: "versioned-policy",
        title: "Versioned policy",
        pageType: "policy",
        bodyMarkdown: "First version.",
      },
      actor,
    );
    const second = await repos.pages.update(
      created.id,
      { bodyMarkdown: "Second version." },
      actor,
      { expectedUpdatedAt: created.updatedAt, changeSummary: "Reworded the opening" },
    );
    await repos.pages.update(
      created.id,
      { title: "Versioned policy, renamed", bodyMarkdown: "Third version." },
      actor,
      { expectedUpdatedAt: second.record.updatedAt, changeSummary: "Renamed and rewrote" },
    );

    const listed = (await repos.content.listPages(["policy"])).filter(
      (p) => p.slug === "versioned-policy",
    );
    const found = await repos.content.findPage("versioned-policy", ["policy"]);
    const history = await repos.auditLog.historyFor("page", created.id, 10);

    expect(listed).toHaveLength(1);
    expect(found?.page).toMatchObject({
      title: "Versioned policy, renamed",
      bodyMarkdown: "Third version.",
    });
    expect(history.map((entry) => entry.action)).toEqual(["update", "update", "create"]);
    expect(history.map((entry) => entry.changeSummary)).toEqual([
      "Renamed and rewrote",
      "Reworded the opening",
      null,
    ]);
    expect(history[0]).toMatchObject({
      changedFields: ["title", "bodyMarkdown"],
      actorSubject: actor.email,
    });
    expect(history[0]?.before).toMatchObject({ bodyMarkdown: "Second version." });
    expect(history[0]?.after).toMatchObject({ bodyMarkdown: "Third version." });
    expect(history[1]?.before).toMatchObject({ bodyMarkdown: "First version." });
    expect(history[0]?.createdAt.getTime()).toBeGreaterThan(history[1]?.createdAt.getTime() ?? 0);
  });

  it("lists no guides for a team that has none", async () => {
    expect(await repos.content.listServiceGuides(999_999)).toEqual([]);
  });
});
