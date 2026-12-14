// A fake search service for unit tests of the routes. Every title and word here is invented.

import { RESULTS_PER_PAGE } from "../../src/services/search/search-service.js";
import type {
  SearchResult,
  SearchResults,
  SearchService,
} from "../../src/services/search/search-service.js";

export interface FakeSearch extends SearchService {
  /** Each search that was run, in order. */
  readonly calls: { readonly query: string; readonly page: number }[];
}

export function searchResult(overrides: Partial<SearchResult> = {}): SearchResult {
  return {
    kind: "tool",
    title: "Pipeline Pilot",
    href: "/tools/pipeline-pilot",
    snippet: "Builds and checks code with a pipeline.",
    ...overrides,
  };
}

/**
 * Finds `results` (and says there were `total`, which defaults to how many
 * there are) for any query. With none, every search finds nothing.
 */
export function fakeSearch(
  results: readonly SearchResult[] = [],
  total: number = results.length,
): FakeSearch {
  const calls: { query: string; page: number }[] = [];
  return {
    calls,
    search: (query, page) => {
      calls.push({ query, page });
      const found: SearchResults = { total, page, pageSize: RESULTS_PER_PAGE, results };
      return Promise.resolve(found);
    },
  };
}

/** Finds nothing for any query. For tests that aren't about search. */
export const noSearch: SearchService = fakeSearch();
