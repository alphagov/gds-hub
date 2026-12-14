import { describe, expect, it } from "vitest";
import {
  pagination,
  presentSearch,
  snippetParts,
  TOO_SHORT_MESSAGE,
} from "../../src/presenters/search.js";
import { MATCH_END, MATCH_START } from "../../src/repositories/index.js";
import { searchResult } from "./search-fixtures.js";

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
      results: total === 0 ? [] : [searchResult()],
    });

    expect(presentSearch(query, found(0)).summary).toBe("There are no results for “pipeline”");
    expect(presentSearch(query, found(1)).summary).toBe("1 result for “pipeline”");
    expect(presentSearch(query, found(25)).summary).toBe("25 results for “pipeline”");
  });

  it("gives advice only when there are no results", () => {
    const query = { kind: "ok", text: "pipeline" } as const;

    expect(
      presentSearch(query, { total: 0, page: 1, pageSize: 10, results: [] }).noResultsAdvice,
    ).not.toEqual([]);
    expect(
      presentSearch(query, { total: 1, page: 1, pageSize: 10, results: [searchResult()] })
        .noResultsAdvice,
    ).toEqual([]);
  });

  it("labels each result with what it is", () => {
    const page = presentSearch(
      { kind: "ok", text: "pipeline" },
      {
        total: 2,
        page: 1,
        pageSize: 10,
        results: [searchResult({ kind: "policy" }), searchResult({ kind: "service_guide" })],
      },
    );

    expect(page.results.map((result) => result.kindLabel)).toEqual(["Policy", "Service guide"]);
  });
});
