import { MATCH_END, MATCH_START, plainWords } from "../repositories/index.js";
import type { SearchFilterName, SearchFilters } from "../repositories/index.js";
import type {
  ResultKind,
  SearchQuery,
  SearchResult,
  SearchResults,
} from "../services/search/search-service.js";
import { MIN_QUERY_LENGTH, SEARCH_FILTERS } from "../services/search/search-service.js";
import { SECTIONS } from "../site-map.js";
import type {
  PaginationViewModel,
  PaginationItemViewModel,
  SearchFiltersViewModel,
  SearchResultViewModel,
  SearchViewModel,
  SnippetPart,
} from "../view-models.js";
import { HOME_BREADCRUMB, joinNames } from "./format.js";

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

/** What each kind is called in the filter, in the plural. */
const KIND_PLURALS: Readonly<Record<ResultKind, string>> = {
  vendor: "Vendors",
  tool: "Tools",
  instance: "Instances",
  capability: "Capabilities",
  product_team_service: "Services",
  business_unit: "Business units",
  policy: "Policies",
  guidance: "Guidance",
  service_guide: "Service guides",
};

/** How each filter looks and reads: its field, and what each of its values is called. */
interface FilterCopy {
  readonly label: string;
  readonly allLabel: string;
  readonly valueLabels: Readonly<Record<string, string>>;
}

const FILTER_COPY: Readonly<Record<SearchFilterName, FilterCopy>> = {
  kind: { label: "Filter by type", allLabel: "All", valueLabels: KIND_PLURALS },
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

/**
 * The typed characters marked wherever they appear in the text, ignoring case,
 * and nothing else: "cha" marks the start of "chat", not the whole word.
 * Empty when none of the words appear as typed (the database also matches
 * other forms of a word).
 */
function markTyped(text: string, words: readonly string[]): SnippetPart[] {
  const typed = words.filter((word) => word !== "");
  if (typed.length === 0) return [];
  // Typed words are user input: escape them so they match literally and
  // cannot change the meaning of the expression.
  const pattern = new RegExp(
    typed
      .map((word) => word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
      .sort((a, b) => b.length - a.length)
      .join("|"),
    "giu",
  );
  const parts: SnippetPart[] = [];
  let end = 0;
  for (const found of text.matchAll(pattern)) {
    if (found.index > end) parts.push({ text: text.slice(end, found.index), match: false });
    parts.push({ text: found[0], match: true });
    end = found.index + found[0].length;
  }
  if (parts.length === 0) return [];
  if (end < text.length) parts.push({ text: text.slice(end), match: false });
  return parts;
}

/**
 * The parts of text the database marked, with only the typed characters
 * marked when the query is plain words. Text the database found by another
 * form of a word, or from web search syntax, keeps the database's marks.
 */
function partsOf(marked: string, words: readonly string[] | undefined): SnippetPart[] {
  const own = snippetParts(marked);
  if (words === undefined || marked === "") return own;
  const typed = markTyped(own.map((part) => part.text).join(""), words);
  return typed.length > 0 ? typed : own;
}

function presentResult(
  result: SearchResult,
  words: readonly string[] | undefined,
): SearchResultViewModel {
  return {
    title: result.title,
    titleParts: partsOf(result.titleMarked, words),
    href: result.href,
    kindLabel: KIND_LABELS[result.kind],
    snippet: partsOf(result.snippet, words),
  };
}

/** The address of a page of results for a query, with the filters chosen. */
export function resultsPath(query: string, page: number, filters: SearchFilters = {}): string {
  const params = new URLSearchParams(query === "" ? {} : { q: query });
  for (const { name, param } of SEARCH_FILTERS) {
    const value = filters[name];
    if (value !== undefined) params.set(param, value);
  }
  if (page > 1) params.set("page", String(page));
  return `${SECTIONS.search.path}?${params.toString()}`;
}

/** Page numbers to show: the first, the last and the ones near the current page, with gaps marked. */
export function pagination(
  query: string,
  current: number,
  lastPage: number,
  filters: SearchFilters = {},
): PaginationViewModel | null {
  if (lastPage <= 1) return null;
  const shown = new Set([1, lastPage, current - 1, current, current + 1]);
  const items: PaginationItemViewModel[] = [];
  let previous = 0;
  for (const number of [...shown].filter((n) => n >= 1 && n <= lastPage).sort((a, b) => a - b)) {
    if (number - previous > 1) items.push({ ellipsis: true });
    items.push({ number, href: resultsPath(query, number, filters), current: number === current });
    previous = number;
  }
  return {
    items,
    ...(current > 1 ? { previous: { href: resultsPath(query, current - 1, filters) } } : {}),
    ...(current < lastPage ? { next: { href: resultsPath(query, current + 1, filters) } } : {}),
  };
}

/** What the chosen filters are called, for the heading: " in Tools". */
function filteredBy(filters: SearchFilters): string {
  const chosen = SEARCH_FILTERS.flatMap(({ name }) => {
    const value = filters[name];
    return value === undefined ? [] : [FILTER_COPY[name].valueLabels[value] ?? value];
  });
  const names = joinNames(chosen);
  return names === null ? "" : ` in ${names}`;
}

function summaryOf(total: number, query: string, filters: SearchFilters): string {
  const where = filteredBy(filters);
  const words = query === "" ? "" : ` for “${query}”`;
  if (total === 0) return `There are no results${words}${where}`;
  return `${total === 1 ? "1 result" : `${total} results`}${words}${where}`;
}

/**
 * The fields of the filter form, one for each filter the service has. Each
 * offers All, then each value that has results for the query (in the order the
 * service lists them), then the chosen value even if it has none, so the box
 * always shows what is applied. Made from the service's lists, so a new value
 * or filter appears without a change to the template.
 */
function filtersOf(query: string, results: SearchResults | undefined): SearchFiltersViewModel {
  return {
    action: SECTIONS.search.path,
    query,
    fields: SEARCH_FILTERS.map(({ name, param, values }) => {
      const copy = FILTER_COPY[name];
      const chosen = results?.filters[name];
      // Before a search there are no counts to show, so every value is offered as it is.
      const counts =
        results === undefined
          ? undefined
          : new Map(results.facets[name].map(({ value, count }) => [value, count]));
      const withCount = (label: string, count: number | undefined): string =>
        count === undefined ? label : `${label} (${count})`;
      const all =
        counts === undefined ? undefined : [...counts.values()].reduce((a, b) => a + b, 0);
      return {
        id: `search-${param}`,
        name: param,
        label: copy.label,
        items: [
          { value: "", text: withCount(copy.allLabel, all), selected: chosen === undefined },
          ...values
            .filter((value) => counts === undefined || counts.has(value) || value === chosen)
            .map((value) => ({
              value,
              text: withCount(
                copy.valueLabels[value] ?? value,
                counts === undefined ? undefined : (counts.get(value) ?? 0),
              ),
              selected: value === chosen,
            })),
        ],
      };
    }),
  };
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
    summary: results === undefined ? null : summaryOf(results.total, typed, results.filters),
    results:
      results === undefined
        ? []
        : results.results.map((result) => presentResult(result, plainWords(typed))),
    pagination:
      results === undefined ? null : pagination(typed, results.page, lastPage, results.filters),
    noResultsAdvice: results !== undefined && results.total === 0 ? NO_RESULTS_ADVICE : [],
    filters: filtersOf(typed, results),
  };
}
