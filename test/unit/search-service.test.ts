import { describe, expect, it } from "vitest";
import { SEARCHABLE_ENTITY_TYPES } from "../../src/db/schema/index.js";
import type { SearchFilters, SearchHit, SearchPage } from "../../src/repositories/index.js";
import {
  createSearchService,
  MAX_QUERY_LENGTH,
  parsePageNumber,
  parseSearchFilters,
  parseSearchQuery,
  RESULT_KINDS,
  RESULTS_PER_PAGE,
} from "../../src/services/search/search-service.js";

/** A hit; unless told otherwise its kind is what the view gives: the entity type, or a page's type. */
function hit(overrides: Partial<SearchHit> = {}): SearchHit {
  const base = { entityType: "tool", subtype: null, ...overrides } as const;
  return {
    entityId: 1,
    slug: "pipeline-pilot",
    title: "Pipeline Pilot",
    titleMarked: overrides.title ?? "Pipeline Pilot",
    summary: null,
    snippet: "",
    kind: base.entityType === "page" ? (base.subtype ?? "") : base.entityType,
    ...base,
    ...overrides,
  };
}

function serviceFinding(
  hits: readonly SearchHit[],
  total = hits.length,
  facets: SearchPage["facets"] = { kind: [] },
) {
  const asked: {
    query: string;
    limit: number;
    offset: number;
    filters: SearchFilters | undefined;
  }[] = [];
  const service = createSearchService({
    search: {
      search: (query, { limit, offset, filters }) => {
        asked.push({ query, limit, offset, filters });
        const page: SearchPage = { total, hits, facets };
        return Promise.resolve(page);
      },
    },
  });
  return { service, asked };
}

describe("parseSearchQuery", () => {
  it("treats nothing typed, and only spaces, as no search", () => {
    expect(parseSearchQuery(undefined)).toEqual({ kind: "none" });
    expect(parseSearchQuery("")).toEqual({ kind: "none" });
    expect(parseSearchQuery("   ")).toEqual({ kind: "none" });
  });

  it("treats a value that is not text, such as a repeated parameter, as no search", () => {
    expect(parseSearchQuery(["a", "b"])).toEqual({ kind: "none" });
    expect(parseSearchQuery({ q: "x" })).toEqual({ kind: "none" });
  });

  it("refuses fewer than two characters, ignoring spaces at either end", () => {
    expect(parseSearchQuery("a")).toEqual({ kind: "too_short", text: "a" });
    expect(parseSearchQuery("  a ")).toEqual({ kind: "too_short", text: "a" });
  });

  it("accepts two characters", () => {
    expect(parseSearchQuery("ci")).toEqual({ kind: "ok", text: "ci" });
    expect(parseSearchQuery(" ci ")).toEqual({ kind: "ok", text: "ci" });
  });

  it("counts characters, not bytes", () => {
    expect(parseSearchQuery("é")).toEqual({ kind: "too_short", text: "é" });
    expect(parseSearchQuery("éé")).toEqual({ kind: "ok", text: "éé" });
    expect(parseSearchQuery("😀")).toEqual({ kind: "too_short", text: "😀" });
  });

  it("makes runs of spaces single", () => {
    expect(parseSearchQuery("build   \t pipeline")).toEqual({
      kind: "ok",
      text: "build pipeline",
    });
  });

  it("turns control characters, which the database refuses, into spaces", () => {
    expect(parseSearchQuery("build\u0000pipeline")).toEqual({ kind: "ok", text: "build pipeline" });
    expect(parseSearchQuery("\u0000\u0007")).toEqual({ kind: "none" });
  });

  it("cuts a long query to the longest allowed", () => {
    const result = parseSearchQuery("a".repeat(MAX_QUERY_LENGTH + 50));

    expect(result.kind).toBe("ok");
    expect(result.kind === "ok" && result.text).toHaveLength(MAX_QUERY_LENGTH);
  });
});

describe("parsePageNumber", () => {
  it.each([
    [undefined, 1],
    ["", 1],
    ["0", 1],
    ["-2", 1],
    ["1.5", 1],
    ["abc", 1],
    ["01", 1],
    [["2", "3"], 1],
    ["1", 1],
    ["3", 3],
    ["99999", 1],
  ])("reads %j as page %i", (raw, expected) => {
    expect(parsePageNumber(raw)).toBe(expected);
  });
});

describe("the search service", () => {
  it("asks for the page of results that was wanted", async () => {
    const { service, asked } = serviceFinding([], 0);

    await service.search("pipeline", 3);

    expect(asked).toEqual([
      { query: "pipeline", limit: RESULTS_PER_PAGE, offset: 2 * RESULTS_PER_PAGE, filters: {} },
    ]);
  });

  it("returns the total, the page and the results in the order found", async () => {
    const { service } = serviceFinding(
      [hit({ title: "First" }), hit({ title: "Second", slug: "second" })],
      12,
    );

    const found = await service.search("pipeline", 2);

    expect(found.total).toBe(12);
    expect(found.page).toBe(2);
    expect(found.pageSize).toBe(RESULTS_PER_PAGE);
    expect(found.results.map((result) => result.title)).toEqual(["First", "Second"]);
  });

  it("links every kind of record that has a page to it", async () => {
    const cases: [SearchHit, string, string][] = [
      [hit({ entityType: "vendor", slug: "kestrel-cloud" }), "/vendors/kestrel-cloud", "vendor"],
      [hit({ entityType: "tool", slug: "pipeline-pilot" }), "/tools/pipeline-pilot", "tool"],
      [hit({ entityType: "instance", slug: "sentinel" }), "/instances/sentinel", "instance"],
      [
        hit({ entityType: "capability", slug: "continuous-integration" }),
        "/capabilities/continuous-integration",
        "capability",
      ],
      [
        hit({ entityType: "product_team_service", slug: "build-tools-team" }),
        "/services/build-tools-team",
        "product_team_service",
      ],
      [
        hit({ entityType: "business_unit", slug: "developer-experience" }),
        "/business-units/developer-experience",
        "business_unit",
      ],
      [
        hit({ entityType: "page", subtype: "policy", slug: "software-approval" }),
        "/policies/software-approval",
        "policy",
      ],
      [
        hit({ entityType: "page", subtype: "guidance", slug: "setting-up" }),
        "/guidance/setting-up",
        "guidance",
      ],
      [
        hit({ entityType: "page", subtype: "service_guide", slug: "on-call" }),
        "/guidance/on-call",
        "service_guide",
      ],
    ];
    const { service } = serviceFinding(cases.map(([found]) => found));

    const { results } = await service.search("anything", 1);

    expect(results.map(({ href, kind }) => [href, kind])).toEqual(
      cases.map(([, href, kind]) => [href, kind]),
    );
  });

  it("encodes a slug that would change the address", async () => {
    const { service } = serviceFinding([hit({ slug: "a/b?c" })]);

    const { results } = await service.search("anything", 1);

    expect(results[0]?.href).toBe("/tools/a%2Fb%3Fc");
  });

  it("leaves out records that have no page to link to", async () => {
    const { service } = serviceFinding([
      hit({ entityType: "ownership_level", slug: "managed" }),
      hit({ entityType: "page", subtype: "general", slug: "about" }),
      hit({ entityType: "page", subtype: "whats_new", slug: "news" }),
      hit({ entityType: "page", subtype: null, slug: "no-type" }),
      hit({ title: "Kept" }),
    ]);

    const { results } = await service.search("anything", 1);

    expect(results.map((result) => result.title)).toEqual(["Kept"]);
  });

  // The record has to be a searchable type that has a link, or have been left out on purpose.
  it("has been told what to do with every searchable type", async () => {
    const left = new Set(["ownership_level"]);
    for (const entityType of SEARCHABLE_ENTITY_TYPES) {
      const { service } = serviceFinding([
        hit({ entityType, subtype: entityType === "page" ? "policy" : null }),
      ]);

      const { results } = await service.search("anything", 1);

      expect(results.length, entityType).toBe(left.has(entityType) ? 0 : 1);
    }
  });
});

describe("parseSearchFilters", () => {
  it("accepts each kind of result and nothing else", () => {
    for (const kind of RESULT_KINDS) expect(parseSearchFilters({ type: kind })).toEqual({ kind });
    expect(parseSearchFilters({ type: "" })).toEqual({});
    expect(parseSearchFilters({ type: "ownership_level" })).toEqual({});
    expect(parseSearchFilters({ type: "tool'; DROP TABLE tools;--" })).toEqual({});
    expect(parseSearchFilters({ type: ["tool"] })).toEqual({});
    expect(parseSearchFilters({})).toEqual({});
  });

  it("ignores parameters that are not filters", () => {
    expect(parseSearchFilters({ q: "tool", page: "2", kind: "tool" })).toEqual({});
  });
});

describe("searching with filters", () => {
  it("asks the repository for the filters chosen, and says which were applied", async () => {
    const { service, asked } = serviceFinding([]);

    const found = await service.search("pipeline", 1, { kind: "policy" });

    expect(asked[0]?.filters).toEqual({ kind: "policy" });
    expect(found.filters).toEqual({ kind: "policy" });
  });

  it("applies no filter when none is chosen", async () => {
    const { service } = serviceFinding([]);

    const found = await service.search("pipeline", 1);

    expect(found.filters).toEqual({});
  });

  it("counts results by value, in the filter's order and leaving out values with none", async () => {
    const { service } = serviceFinding([], 0, {
      kind: [
        { value: "policy", total: 2 },
        { value: "tool", total: 3 },
        { value: "guidance", total: 1 },
        { value: "general", total: 9 },
        { value: "vendor", total: 0 },
      ],
    });

    const found = await service.search("pipeline", 1);

    expect(found.facets.kind).toEqual([
      { value: "tool", count: 3 },
      { value: "policy", count: 2 },
      { value: "guidance", count: 1 },
    ]);
  });
});
