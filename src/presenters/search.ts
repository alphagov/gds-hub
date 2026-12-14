import { MATCH_END, MATCH_START } from "../repositories/index.js";
import type {
  ResultKind,
  SearchQuery,
  SearchResult,
  SearchResults,
} from "../services/search/search-service.js";
import { MIN_QUERY_LENGTH } from "../services/search/search-service.js";
import { SECTIONS } from "../site-map.js";
import type {
  PaginationViewModel,
  PaginationItemViewModel,
  SearchResultViewModel,
  SearchViewModel,
  SnippetPart,
} from "../view-models.js";
import { HOME_BREADCRUMB } from "./format.js";

export const TOO_SHORT_MESSAGE = `Enter at least ${MIN_QUERY_LENGTH} characters`;

const KIND_LABELS: Readonly<Record<ResultKind, string>> = {
  vendor: "Vendor",
  tool: "Tool",
  instance: "Instance",
  capability: "Capability",
  product_team_service: "Service",
  business_unit: "Business unit",
  policy: "Policy",
  guidance: "Guidance",
  service_guide: "Service guide",
};

const NO_RESULTS_ADVICE = [
  "Check your spelling.",
  "Try different words, or fewer of them.",
  "Search for a tool, a service, a policy or a topic.",
];

/**
 * Splits a snippet at the markers the database put around matched words.
 * The text is only ever plain text: the template escapes it, and wraps the
 * matched parts in <mark> itself.
 */
export function snippetParts(snippet: string): SnippetPart[] {
  const parts: SnippetPart[] = [];
  let matched = false;
  let text = "";
  const flush = (): void => {
    if (text !== "") parts.push({ text, match: matched });
    text = "";
  };
  for (const character of snippet) {
    if (character === MATCH_START || character === MATCH_END) {
      flush();
      matched = character === MATCH_START;
    } else {
      text += character;
    }
  }
  flush();
  return parts;
}

function presentResult(result: SearchResult): SearchResultViewModel {
  return {
    title: result.title,
    href: result.href,
    kindLabel: KIND_LABELS[result.kind],
    snippet: snippetParts(result.snippet),
  };
}

function resultsPath(query: string, page: number): string {
  const params = new URLSearchParams({ q: query });
  if (page > 1) params.set("page", String(page));
  return `${SECTIONS.search.path}?${params.toString()}`;
}

/** Page numbers to show: the first, the last and the ones near the current page, with gaps marked. */
export function pagination(
  query: string,
  current: number,
  lastPage: number,
): PaginationViewModel | null {
  if (lastPage <= 1) return null;
  const shown = new Set([1, lastPage, current - 1, current, current + 1]);
  const items: PaginationItemViewModel[] = [];
  let previous = 0;
  for (const number of [...shown].filter((n) => n >= 1 && n <= lastPage).sort((a, b) => a - b)) {
    if (number - previous > 1) items.push({ ellipsis: true });
    items.push({ number, href: resultsPath(query, number), current: number === current });
    previous = number;
  }
  return {
    items,
    ...(current > 1 ? { previous: { href: resultsPath(query, current - 1) } } : {}),
    ...(current < lastPage ? { next: { href: resultsPath(query, current + 1) } } : {}),
  };
}

function summaryOf(total: number, query: string): string {
  if (total === 0) return `There are no results for “${query}”`;
  return total === 1 ? `1 result for “${query}”` : `${total} results for “${query}”`;
}

/** The search page: the form on its own, with a problem with the words typed, or with results. */
export function presentSearch(
  query: SearchQuery,
  results: SearchResults | undefined,
): SearchViewModel {
  const typed = query.kind === "none" ? "" : query.text;
  const error = query.kind === "too_short" ? TOO_SHORT_MESSAGE : null;
  const lastPage =
    results === undefined ? 1 : Math.max(1, Math.ceil(results.total / results.pageSize));
  return {
    title: "Search results",
    breadcrumbs: [HOME_BREADCRUMB],
    hasError: error !== null,
    search: { query: typed, error },
    summary: results === undefined ? null : summaryOf(results.total, typed),
    results: results === undefined ? [] : results.results.map(presentResult),
    pagination: results === undefined ? null : pagination(typed, results.page, lastPage),
    noResultsAdvice: results !== undefined && results.total === 0 ? NO_RESULTS_ADVICE : [],
  };
}
