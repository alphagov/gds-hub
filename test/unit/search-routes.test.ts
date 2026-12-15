import * as cheerio from "cheerio";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RESULTS_PER_PAGE } from "../../src/services/search/search-service.js";
import { createApp } from "../../src/app.js";
import { silentLogger } from "../../src/lib/logger.js";
import { MATCH_END, MATCH_START } from "../../src/repositories/index.js";
import { fakeCatalogue } from "./catalogue-fixtures.js";
import { fakeContent } from "./content-fixtures.js";
import { noRedirects, startApp, testConfig, type RunningApp } from "./helpers.js";
import { fakeSearch, searchResult, type FakeSearch } from "./search-fixtures.js";

// The search page, with a fake search service.

vi.setConfig({ testTimeout: 30_000 });

let running: RunningApp | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
});

async function start(search: FakeSearch): Promise<void> {
  running = await startApp(
    createApp({
      config: testConfig,
      logger: silentLogger,
      catalogue: fakeCatalogue(),
      content: fakeContent(),
      search,
      redirects: noRedirects,
    }),
  );
}

async function get(path: string): Promise<{ response: Response; $: cheerio.CheerioAPI }> {
  const response = await fetch(`${running?.baseUrl ?? ""}${path}`);
  return { response, $: cheerio.load(await response.text()) };
}

describe("the search box on every page", () => {
  it("is on pages other than search, and sends the words to the search page", async () => {
    await start(fakeSearch());

    const { $ } = await get("/no-such-page");

    const form = $("form[role=search]");
    expect(form).toHaveLength(1);
    expect(form.attr("action")).toBe("/search");
    expect(form.attr("method")).toBe("get");
    expect(form.find("input[name=q]:not([type=hidden])")).toHaveLength(1);
    expect(form.find("label").text()).toContain("Search the GDS Hub");
  });

  it("is the only search form on the search page, and is filled in with the words typed", async () => {
    await start(fakeSearch([searchResult()]));

    const { $ } = await get("/search?q=pipeline");

    expect($("form[role=search]")).toHaveLength(1);
    expect($("input[name=q]:not([type=hidden])")).toHaveLength(1);
    expect($("input[name=q]:not([type=hidden])").attr("id")).toBe("site-search");
    expect($("input[name=q]:not([type=hidden])").attr("value")).toBe("pipeline");
  });

  it("is below the navigation on the search page, as on every other page", async () => {
    await start(fakeSearch());

    const other = (await get("/no-such-page")).$;
    const search = (await get("/search")).$;

    const before = (page: cheerio.CheerioAPI) =>
      page("body").html()?.indexOf("govuk-service-navigation") ?? -1;
    const form = (page: cheerio.CheerioAPI) =>
      page("body").html()?.indexOf("app-site-search") ?? -1;
    expect(form(search)).toBeGreaterThan(before(search));
    expect(form(other)).toBeGreaterThan(before(other));
    expect(form(search) - before(search)).toBeLessThan(form(other) - before(other) + 2000);
  });
});

describe("the search page", () => {
  it("sends a page past the last one to the last page", async () => {
    await start(fakeSearch([searchResult()], 2 * RESULTS_PER_PAGE + 5));

    const response = await fetch(`${running?.baseUrl ?? ""}/search?q=pipeline&page=9`, {
      redirect: "manual",
    });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/search?q=pipeline&page=3");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("shows the form on its own, and searches nothing, when nothing was typed", async () => {
    const search = fakeSearch();
    await start(search);

    const { response, $ } = await get("/search");

    expect(response.status).toBe(200);
    expect($("h1").text()).toBe("Search results");
    expect($("form[action='/search'][method=get] input[name=q]:not([type=hidden])")).toHaveLength(
      1,
    );
    expect($("form").attr("role")).toBe("search");
    expect($("h2[aria-live]")).toHaveLength(0);
    expect($("[data-app-search-error]").attr("hidden")).toBeDefined();
    expect(search.calls).toEqual([]);
  });

  it("is never cached", async () => {
    await start(fakeSearch());

    const { response } = await get("/search?q=pipeline");

    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("shows the error summary and the message beside the box for a query that is too short, and searches nothing", async () => {
    const search = fakeSearch([searchResult()]);
    await start(search);

    const { response, $ } = await get("/search?q=a");

    expect(response.status).toBe(400);
    expect($("[data-app-search-error]").attr("hidden")).toBeUndefined();
    expect($(".govuk-error-summary").text()).toContain("Enter at least 2 characters");
    expect($(".govuk-error-summary a").attr("href")).toBe("#site-search");
    expect($("#site-search-error").text()).toContain("Enter at least 2 characters");
    expect($("input[name=q]:not([type=hidden])").attr("value")).toBe("a");
    expect($("title").text()).toMatch(/^\s*Error: /);
    expect($(".app-search-results")).toHaveLength(0);
    expect(search.calls).toEqual([]);
  });

  it("treats spaces as not counting towards the length", async () => {
    const search = fakeSearch();
    await start(search);

    const { response } = await get(`/search?q=${encodeURIComponent("  a   ")}`);

    expect(response.status).toBe(400);
    expect(search.calls).toEqual([]);
  });

  it("keeps the hidden error summary and the length on the page for the page script", async () => {
    await start(fakeSearch());

    const { $ } = await get("/search");

    expect($("[data-app-search-error]").attr("hidden")).toBeDefined();
    expect($("form[data-app-search]").attr("data-app-min-length")).toBe("2");
    expect($("form[data-app-search]").attr("data-app-error-message")).toBe(
      "Enter at least 2 characters",
    );
  });

  it("searches for the words typed, with the box filled in again", async () => {
    const search = fakeSearch([searchResult()]);
    await start(search);

    const { response, $ } = await get("/search?q=%20build%20%20pipeline%20");

    expect(response.status).toBe(200);
    expect(search.calls).toEqual([{ query: "build pipeline", page: 1, filters: {} }]);
    expect($("input[name=q]:not([type=hidden])").attr("value")).toBe("build pipeline");
  });

  it("lists the results as links, with what each one is and the matched words marked", async () => {
    await start(
      fakeSearch(
        [
          searchResult({
            title: "Pipeline Pilot",
            href: "/tools/pipeline-pilot",
            kind: "tool",
            snippet: `Builds code with a ${MATCH_START}pipeline${MATCH_END}.`,
          }),
          searchResult({
            title: "Software approval",
            href: "/policies/software-approval",
            kind: "policy",
          }),
        ],
        2,
      ),
    );

    const { $ } = await get("/search?q=pipeline");

    expect($("h2[aria-live]").text()).toBe("2 results for “pipeline”");
    const items = $(".app-search-results li");
    expect(items).toHaveLength(2);
    expect(items.first().find("a").attr("href")).toBe("/tools/pipeline-pilot");
    expect(items.first().text()).toContain("Tool");
    expect(items.first().find("a mark").text()).toBe("Pipeline");
    expect(items.first().find("p mark").text()).toBe("pipeline");
    expect(items.eq(1).text()).toContain("Policy");
  });

  it("shows words that look like HTML as text, never as markup", async () => {
    await start(
      fakeSearch([
        searchResult({
          title: "<img src=x onerror=alert(1)>",
          snippet: `<script>alert(1)</script> ${MATCH_START}<b>bold</b>${MATCH_END}`,
        }),
      ]),
    );

    const { response, $ } = await get("/search?q=%3Cem%3E");
    const html = $.html();

    expect(response.status).toBe(200);
    expect($("script:not([src])").text()).not.toContain("alert(1)");
    expect($("img[onerror]")).toHaveLength(0);
    expect($("mark").text()).toBe("<b>bold</b>");
    expect(html).not.toContain("<script>alert(1)");
    expect($("input[name=q]:not([type=hidden])").attr("value")).toBe("<em>");
  });

  it("says so, with advice, when nothing matches", async () => {
    await start(fakeSearch([], 0));

    const { response, $ } = await get("/search?q=zzzz");

    expect(response.status).toBe(200);
    expect($("h2[aria-live]").text()).toBe("There are no results for “zzzz”");
    expect($(".govuk-list--bullet li").length).toBeGreaterThan(0);
  });

  it("pages the results, and keeps the words in the links", async () => {
    const search = fakeSearch([searchResult()], 2 * RESULTS_PER_PAGE + 5);
    await start(search);

    const { $ } = await get("/search?q=pipeline&page=2");

    expect(search.calls).toEqual([{ query: "pipeline", page: 2, filters: {} }]);
    expect($(".govuk-pagination__link[aria-current=page]").text().trim()).toBe("2");
    expect($(".govuk-pagination__next a").attr("href")).toBe("/search?q=pipeline&page=3");
    expect($(".govuk-pagination__prev a").attr("href")).toBe("/search?q=pipeline");
  });

  it("limits the search to the chosen type, and keeps it in the links and the redirect", async () => {
    const search = fakeSearch([searchResult()], 2 * RESULTS_PER_PAGE + 5, {
      kind: [
        { value: "tool", count: 2 * RESULTS_PER_PAGE + 5 },
        { value: "policy", count: 3 },
      ],
    });
    await start(search);

    const { $ } = await get("/search?q=pipeline&type=tool&page=2");
    const past = await fetch(`${running?.baseUrl ?? ""}/search?q=pipeline&type=tool&page=9`, {
      redirect: "manual",
    });

    expect(search.calls[0]).toEqual({ query: "pipeline", page: 2, filters: { kind: "tool" } });
    expect($("h2[aria-live]").text()).toBe(
      `${2 * RESULTS_PER_PAGE + 5} results for “pipeline” in Tools`,
    );
    expect($(".govuk-pagination__next a").attr("href")).toBe("/search?q=pipeline&type=tool&page=3");
    expect(past.headers.get("location")).toBe("/search?q=pipeline&type=tool&page=3");
  });

  it("shows a drop-down of types, with All as the default, that sends the words again", async () => {
    await start(
      fakeSearch([searchResult()], 5, {
        kind: [
          { value: "tool", count: 3 },
          { value: "policy", count: 2 },
        ],
      }),
    );

    const { $ } = await get("/search?q=pipeline");

    const filter = $("form.app-search-filter");
    expect(filter.attr("method")).toBe("get");
    expect(filter.find("input[type=hidden][name=q]").attr("value")).toBe("pipeline");
    expect(filter.find("select[name=type]")).toHaveLength(1);
    expect(filter.find("select[name=type]").attr("multiple")).toBeUndefined();
    expect(filter.find("label[for=search-type]").text().trim()).toBe("Filter by type");
    expect(
      filter
        .find("option")
        .map((_, option) => $(option).text())
        .get(),
    ).toEqual(["All (5)", "Tools (3)", "Policies (2)"]);
    expect(filter.find("option[selected]").attr("value")).toBe("");
    expect(filter.find("button").text().trim()).toBe("Apply filter");
  });

  it("selects the chosen type in the drop-down", async () => {
    await start(fakeSearch([searchResult()], 3, { kind: [{ value: "tool", count: 3 }] }));

    const { $ } = await get("/search?q=pipeline&type=tool");

    expect($("select[name=type] option[selected]").attr("value")).toBe("tool");
  });

  it("ignores a type it doesn't know and searches every type", async () => {
    const search = fakeSearch([searchResult()]);
    await start(search);

    await get("/search?q=pipeline&type=nonsense");
    await get("/search?q=pipeline&type=tool&type=policy");

    expect(search.calls).toEqual([
      { query: "pipeline", page: 1, filters: {} },
      { query: "pipeline", page: 1, filters: {} },
    ]);
  });

  it("sends a type left at All, or one it doesn't know, to the address without it", async () => {
    await start(fakeSearch([searchResult()]));

    for (const query of ["type=", "type=nonsense"]) {
      const response = await fetch(`${running?.baseUrl ?? ""}/search?q=pipeline&${query}&page=2`, {
        redirect: "manual",
      });

      expect(response.status, query).toBe(302);
      expect(response.headers.get("location"), query).toBe("/search?q=pipeline&page=2");
    }
  });

  it("shows the type filter, below the search box, when nothing was searched", async () => {
    const search = fakeSearch();
    await start(search);

    const { $ } = await get("/search");

    expect($("form.app-search-filter select[name=type]")).toHaveLength(1);
    expect($("form.app-search-filter input[name=q]")).toHaveLength(0);
    expect(search.calls).toEqual([]);
  });

  it("lists everything of a type when only the type is chosen", async () => {
    const search = fakeSearch([searchResult()], 1, { kind: [{ value: "tool", count: 1 }] });
    await start(search);

    const { $ } = await get("/search?type=tool");

    expect(search.calls).toEqual([{ query: "", page: 1, filters: { kind: "tool" } }]);
    expect($("h2[aria-live]").text()).toBe("1 result in Tools");
    expect($(".app-search-results__item")).toHaveLength(1);
  });

  it("goes to the first page for a page number that makes no sense", async () => {
    const search = fakeSearch([searchResult()]);
    await start(search);

    await get("/search?q=pipeline&page=abc");
    await get("/search?q=pipeline&page=-1");

    expect(search.calls.map((call) => call.page)).toEqual([1, 1]);
  });

  it("treats a repeated parameter as nothing typed, rather than failing", async () => {
    const search = fakeSearch();
    await start(search);

    const { response } = await get("/search?q=ab&q=cd");

    expect(response.status).toBe(200);
    expect(search.calls).toEqual([]);
  });

  it("shows the problem page when the search fails", async () => {
    const failing = fakeSearch();
    failing.search = () => Promise.reject(new Error("database down"));
    await start(failing);

    const { response } = await get("/search?q=pipeline");

    expect(response.status).toBe(500);
  });
});
