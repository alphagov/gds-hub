// A fake search service for unit tests of the routes. Every title and word here is invented.

import { RESULTS_PER_PAGE } from "../../src/services/search/search-service.js";
import type { SearchFilters } from "../../src/repositories/index.js";
import type {
  SearchResult,
  SearchResults,
  SearchService,
} from "../../src/services/search/search-service.js";

export interface FakeSearch extends SearchService {
  /** Each search that was run, in order. */
  readonly calls: {
    readonly query: string;
    readonly page: number;
    readonly filters?: SearchFilters;
  }[];
}

export function searchResult(overrides: Partial<SearchResult> = {}): SearchResult {
  return {
    kind: "tool",
    title: "Pipeline Pilot",
    titleMarked: overrides.title ?? "Pipeline Pilot",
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
  facets?: SearchResults["facets"],
): FakeSearch {
  const calls: { query: string; page: number; filters?: SearchFilters }[] = [];
  return {
    calls,
    search: (query, page, filters) => {
      calls.push(filters === undefined ? { query, page } : { query, page, filters });
      const found: SearchResults = {
        total,
        page,
        pageSize: RESULTS_PER_PAGE,
        results,
        filters: filters ?? {},
        facets: facets ?? { kind: [] },
      };
      return Promise.resolve(found);
    },
  };
}

/** Finds nothing for any query. For tests that aren't about search. */
export const noSearch: SearchService = fakeSearch();
