import * as cheerio from "cheerio";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { silentLogger } from "../../src/lib/logger.js";
import { presentLastEdited } from "../../src/presenters/last-edited.js";
import type { AuditEntry, SluggedEntityType } from "../../src/repositories/index.js";
import type { LastUpdated } from "../../src/services/audit/audit-service.js";
import { fakeCatalogue } from "./catalogue-fixtures.js";
import { fakeContent } from "./content-fixtures.js";
import { noRedirects, startApp, testConfig, type RunningApp } from "./helpers.js";
import { noSearch } from "./search-fixtures.js";

vi.setConfig({ testTimeout: 30_000 });

const AT = new Date("2026-12-09T15:30:00Z");

function change(by: string, subject: string): LastUpdated {
  return { at: AT, by, subject, action: "update" };
}

function auditEntry(actorName: string, actorSubject: string): AuditEntry {
  return {
    id: 1,
    entityType: "tool",
    entityId: 1,
    action: "update",
    before: { name: "Old" },
    after: { name: "New" },
    changedFields: ["name"],
    actorName,
    actorSubject,
    requestId: null,
    changeSummary: null,
    createdAt: AT,
  };
}

describe("presentLastEdited", () => {
  it("gives the editor's name and the date", () => {
    expect(presentLastEdited(change("Jane Smith", "jane.smith@example.com"))).toEqual({
      text: "Last edited by Jane Smith on 9 December 2026",
    });
  });

  it("gives only the date when the change has no name, so no email is shown", () => {
    expect(presentLastEdited(change("jane.smith@example.com", "jane.smith@example.com"))).toEqual({
      text: "Last edited on 9 December 2026",
    });
  });

  it("gives only the date for a change the system made", () => {
    expect(presentLastEdited(change("Seed script", "system:seed"))?.text).toBe(
      "Last edited on 9 December 2026",
    );
  });

  it("uses the date in London", () => {
    const late = {
      ...change("Jane Smith", "jane.smith@example.com"),
      at: new Date("2026-07-01T23:30:00Z"),
    };
    expect(presentLastEdited(late)?.text).toBe("Last edited by Jane Smith on 2 July 2026");
  });

  it("gives nothing for a record with no recorded change", () => {
    expect(presentLastEdited(undefined)).toBeNull();
  });
});

describe("the read pages", () => {
  const asked: [SluggedEntityType, string][] = [];
  let running: RunningApp;

  beforeAll(async () => {
    running = await startApp(
      createApp({
        config: testConfig,
        logger: silentLogger,
        catalogue: fakeCatalogue(),
        content: fakeContent(),
        search: noSearch,
        redirects: noRedirects,
        history: {
          historyBySlug: (type, slug) => {
            asked.push([type, slug]);
            return Promise.resolve([auditEntry("Jane <b>Smith</b>", "jane.smith@example.com")]);
          },
        },
      }),
    );
  });

  afterAll(async () => {
    await running.close();
  });

  it.each([
    ["/tools/atlas-maker", "tool"],
    ["/instances/atlas-maker-main", "instance"],
    ["/vendors/compass-co", "vendor"],
    ["/services/mapping-team", "product_team_service"],
    ["/policies/cake-rules", "page"],
    ["/guidance/choosing-a-pen", "page"],
  ])("say who last edited %s, escaped", async (path, type) => {
    asked.length = 0;
    const html = await (await fetch(`${running.baseUrl}${path}`)).text();

    expect(asked).toEqual([[type, path.split("/").pop()]]);
    expect(cheerio.load(html)("main").text()).toContain(
      "Last edited by Jane <b>Smith</b> on 9 December 2026",
    );
  });

  it("list the record's changes with old and new values, escaped", async () => {
    const $ = cheerio.load(await (await fetch(`${running.baseUrl}/tools/atlas-maker`)).text());
    const details = $("main .govuk-details").last();

    expect(details.find(".govuk-details__summary-text").text().trim()).toBe("Change history");
    expect(details.find("h3").text()).toBe(
      "Updated by Jane <b>Smith</b> on 9 December 2026 at 3:30pm",
    );
    expect(
      details
        .find("tbody tr")
        .map((_, row) => $(row).text().replace(/\s+/g, " ").trim())
        .get(),
    ).toEqual(["Name Old New"]);
  });

  it("don't say on a listing", async () => {
    asked.length = 0;
    const html = await (await fetch(`${running.baseUrl}/tools`)).text();

    expect(asked).toEqual([]);
    expect(html).not.toContain("Last edited");
    expect(html).not.toContain("Change history");
  });
});
