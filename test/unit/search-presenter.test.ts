import { describe, expect, it } from "vitest";
import {
  pagination,
  presentSearch,
  snippetParts,
  TOO_SHORT_MESSAGE,
} from "../../src/presenters/search.js";
import { MATCH_END, MATCH_START } from "../../src/repositories/index.js";
import { searchResult } from "./search-fixtures.js";

describe("a result's title", () => {
  it("marks the matched words, as plain text parts", () => {
    const page = presentSearch(
      { kind: "ok", text: "pipe" },
      {
        total: 1,
        page: 1,
        pageSize: 10,
        results: [searchResult({ titleMarked: `${MATCH_START}Pipe${MATCH_END}line Pilot` })],
        filters: {},
        facets: { kind: [] },
      },
    );

    expect(page.results[0]?.titleParts).toEqual([
      { text: "Pipe", match: true },
      { text: "line Pilot", match: false },
    ]);
  });
});

describe("a result's title found from the middle of a word", () => {
  function titlePartsFor(text: string, title: string): unknown {
    const page = presentSearch(
      { kind: "ok", text },
      {
        total: 1,
        page: 1,
        pageSize: 10,
        results: [searchResult({ title, titleMarked: title })],
        filters: {},
        facets: { kind: [] },
      },
    );
    return page.results[0]?.titleParts;
  }

  it("marks the typed words wherever they appear, ignoring case", () => {
    expect(titlePartsFor("re", "Pure Storage")).toEqual([
      { text: "Pu", match: false },
      { text: "re", match: true },
      { text: " Storage", match: false },
    ]);
    expect(titlePartsFor("PU", "Pure Storage")).toEqual([
      { text: "Pu", match: true },
      { text: "re Storage", match: false },
    ]);
  });

  it("marks only the letters and digits of a query with regular expression characters", () => {
    expect(titlePartsFor("c++", "Learn C++ today")).toEqual([
      { text: "Learn ", match: false },
      { text: "C", match: true },
      { text: "++ today", match: false },
    ]);
    expect(titlePartsFor("(a+)+$", "b.b")).toEqual([{ text: "b.b", match: false }]);
    expect(titlePartsFor(".*", "Pure Storage")).toEqual([{ text: "Pure Storage", match: false }]);
  });

  it("marks only the typed characters of a word the database marked whole", () => {
    const page = presentSearch(
      { kind: "ok", text: "cha" },
      {
        total: 1,
        page: 1,
        pageSize: 10,
        results: [
          searchResult({
            title: "Chat tools",
            titleMarked: `${MATCH_START}Chat${MATCH_END} tools`,
            snippet: `Talk in a ${MATCH_START}channel${MATCH_END}.`,
          }),
        ],
        filters: {},
        facets: { kind: [] },
      },
    );

    expect(page.results[0]?.titleParts).toEqual([
      { text: "Cha", match: true },
      { text: "t tools", match: false },
    ]);
    expect(page.results[0]?.snippet).toEqual([
      { text: "Talk in a ", match: false },
      { text: "cha", match: true },
      { text: "nnel.", match: false },
    ]);
  });

  it("keeps the database's marks for another form of a word", () => {
    const page = presentSearch(
      { kind: "ok", text: "runs" },
      {
        total: 1,
        page: 1,
        pageSize: 10,
        results: [
          searchResult({
            title: "Running tests",
            titleMarked: `${MATCH_START}Running${MATCH_END} tests`,
          }),
        ],
        filters: {},
        facets: { kind: [] },
      },
    );

    expect(page.results[0]?.titleParts).toEqual([
      { text: "Running", match: true },
      { text: " tests", match: false },
    ]);
  });

  it("leaves a title alone when the query has web search syntax", () => {
    expect(titlePartsFor('"pure storage"', "Pure Storage")).toEqual([
      { text: "Pure Storage", match: false },
    ]);
  });
});

describe("snippetParts", () => {
  it("splits text at the markers and marks the matched words", () => {
    const parts = snippetParts(
      `Builds ${MATCH_START}pipeline${MATCH_END} code, ${MATCH_START}fast${MATCH_END}.`,
    );

    expect(parts).toEqual([
      { text: "Builds ", match: false },
      { text: "pipeline", match: true },
      { text: " code, ", match: false },
      { text: "fast", match: true },
      { text: ".", match: false },
    ]);
  });

  it("keeps HTML as plain text", () => {
    const parts = snippetParts(`<script>alert(1)</script> ${MATCH_START}<b>x</b>${MATCH_END}`);

    expect(parts).toEqual([
      { text: "<script>alert(1)</script> ", match: false },
      { text: "<b>x</b>", match: true },
    ]);
  });

  it("gives no parts for an empty snippet", () => {
    expect(snippetParts("")).toEqual([]);
  });
});

describe("pagination", () => {
  it("is not needed for one page", () => {
    expect(pagination("ci", 1, 1)).toBeNull();
  });

  it("links to the other pages with the query and keeps the current one marked", () => {
    const shown = pagination("build tools", 2, 3);

    expect(shown?.items).toEqual([
      { number: 1, href: "/search?q=build+tools", current: false },
      { number: 2, href: "/search?q=build+tools&page=2", current: true },
      { number: 3, href: "/search?q=build+tools&page=3", current: false },
    ]);
    expect(shown?.previous?.href).toBe("/search?q=build+tools");
    expect(shown?.next?.href).toBe("/search?q=build+tools&page=3");
  });

  it("shows a gap in a long run of pages", () => {
    const shown = pagination("ci", 5, 10);

    expect(shown?.items.map((item) => item.number ?? "gap")).toEqual([
      1,
      "gap",
      4,
      5,
      6,
      "gap",
      10,
    ]);
  });

  it("has no previous link on the first page and no next link on the last", () => {
    expect(pagination("ci", 1, 3)?.previous).toBeUndefined();
    expect(pagination("ci", 3, 3)?.next).toBeUndefined();
  });

  it("escapes the query in a link", () => {
    expect(pagination("a&b=c", 1, 2)?.items[1]?.href).toBe("/search?q=a%26b%3Dc&page=2");
  });
});

describe("presentSearch", () => {
  it("is the form on its own when nothing was typed", () => {
    const page = presentSearch({ kind: "none" }, undefined);

    expect(page).toMatchObject({ search: { query: "", error: null }, summary: null, results: [] });
    expect(page.hasError).toBe(false);
  });

  it("says what is wrong with a query that is too short, and shows no results", () => {
    const page = presentSearch({ kind: "too_short", text: "a" }, undefined);

    expect(page).toMatchObject({
      search: { query: "a", error: TOO_SHORT_MESSAGE },
      summary: null,
    });
    expect(page.hasError).toBe(true);
    expect(TOO_SHORT_MESSAGE).toBe("Enter at least 2 characters");
  });

  it("counts the results in words", () => {
    const query = { kind: "ok", text: "pipeline" } as const;
    const found = (total: number) => ({
      total,
      page: 1,
      pageSize: 10,
      filters: {},
      facets: { kind: [] },
      results: total === 0 ? [] : [searchResult()],
    });

    expect(presentSearch(query, found(0)).summary).toBe("There are no results for “pipeline”");
    expect(presentSearch(query, found(1)).summary).toBe("1 result for “pipeline”");
    expect(presentSearch(query, found(25)).summary).toBe("25 results for “pipeline”");
  });

  it("gives advice only when there are no results", () => {
    const query = { kind: "ok", text: "pipeline" } as const;

    expect(
      presentSearch(query, {
        total: 0,
        page: 1,
        pageSize: 10,
        filters: {},
        facets: { kind: [] },
        results: [],
      }).noResultsAdvice,
    ).not.toEqual([]);
    expect(
      presentSearch(query, {
        total: 1,
        page: 1,
        pageSize: 10,
        filters: {},
        facets: { kind: [] },
        results: [searchResult()],
      }).noResultsAdvice,
    ).toEqual([]);
  });

  it("labels each result with what it is", () => {
    const page = presentSearch(
      { kind: "ok", text: "pipeline" },
      {
        total: 2,
        page: 1,
        pageSize: 10,
        filters: {},
        facets: { kind: [] },
        results: [searchResult({ kind: "policy" }), searchResult({ kind: "service_guide" })],
      },
    );

    expect(page.results.map((result) => result.kindLabel)).toEqual(["Policy", "Service guide"]);
  });

  it("names the chosen type in the count", () => {
    const query = { kind: "ok", text: "pipeline" } as const;
    const found = (total: number) => ({
      total,
      page: 1,
      pageSize: 10,
      results: total === 0 ? [] : [searchResult()],
      filters: { kind: "tool" },
      facets: { kind: [] },
    });

    expect(presentSearch(query, found(0)).summary).toBe(
      "There are no results for “pipeline” in Tools",
    );
    expect(presentSearch(query, found(1)).summary).toBe("1 result for “pipeline” in Tools");
    expect(presentSearch(query, found(25)).summary).toBe("25 results for “pipeline” in Tools");
  });

  it("offers All, then each type that has results, with how many", () => {
    const filter = presentSearch(
      { kind: "ok", text: "pipeline" },
      {
        total: 5,
        page: 1,
        pageSize: 10,
        results: [searchResult()],
        filters: {},
        facets: {
          kind: [
            { value: "tool", count: 3 },
            { value: "policy", count: 2 },
          ],
        },
      },
    ).filters;

    expect(filter.fields[0]?.items).toEqual([
      { value: "", text: "All (5)", selected: true },
      { value: "tool", text: "Tools (3)", selected: false },
      { value: "policy", text: "Policies (2)", selected: false },
    ]);
    expect(filter.query).toBe("pipeline");
  });

  it("selects the chosen type, and keeps it in the list when it has no results", () => {
    const filter = presentSearch(
      { kind: "ok", text: "pipeline" },
      {
        total: 0,
        page: 1,
        pageSize: 10,
        results: [],
        filters: { kind: "vendor" },
        facets: { kind: [{ value: "tool", count: 3 }] },
      },
    ).filters;

    expect(filter.fields[0]?.items).toEqual([
      { value: "", text: "All (3)", selected: false },
      { value: "vendor", text: "Vendors (0)", selected: true },
      { value: "tool", text: "Tools (3)", selected: false },
    ]);
  });

  it("offers every type, without counts, when nothing was searched", () => {
    const { filters } = presentSearch({ kind: "none" }, undefined);

    const items = filters.fields[0]?.items ?? [];
    expect(items[0]).toEqual({ value: "", text: "All", selected: true });
    expect(items.map((item) => item.value)).toContain("tool");
    expect(items.every((item) => !item.text.includes("("))).toBe(true);
  });

  it("counts the results of a type without any words", () => {
    const page = presentSearch(
      { kind: "none" },
      {
        total: 2,
        page: 1,
        pageSize: 10,
        results: [searchResult()],
        filters: { kind: "tool" },
        facets: { kind: [{ value: "tool", count: 2 }] },
      },
    );

    expect(page.summary).toBe("2 results in Tools");
    expect(page.filters.query).toBe("");
  });

  it("keeps the chosen type in the page links", () => {
    const links = pagination("ci", 2, 3, { kind: "tool" });

    expect(links?.next?.href).toBe("/search?q=ci&type=tool&page=3");
    expect(links?.previous?.href).toBe("/search?q=ci&type=tool");
  });
});
