import { byFilter } from "../../repositories/index.js";
import type {
  Repositories,
  SearchableEntityType,
  SearchFilterName,
  SearchFilters,
} from "../../repositories/index.js";
import { CATALOGUE_PATHS, CONTENT_PATHS } from "../../site-map.js";

/** The fewest characters a search needs, after the spaces at either end are removed. */
export const MIN_QUERY_LENGTH = 2;
/** Longer queries are cut to this many characters. */
export const MAX_QUERY_LENGTH = 100;
export const RESULTS_PER_PAGE = 20;
/** The last page of results anyone can ask for. */
const MAX_PAGE = 1000;

/** What was typed in the search box, checked. */
export type SearchQuery =
  | { readonly kind: "none" }
  | { readonly kind: "too_short"; readonly text: string }
  | { readonly kind: "ok"; readonly text: string };

// Control characters, including NUL, which the database refuses in text.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]+/g;

/**
 * Checks the search box's value. Nothing typed is not an error: it is the
 * form on its own. The length is counted in characters, not bytes, after the
 * spaces at either end are removed and runs of spaces are made single.
 */
export function parseSearchQuery(raw: unknown): SearchQuery {
  if (typeof raw !== "string") return { kind: "none" };
  const characters = Array.from(
    raw.replace(CONTROL_CHARACTERS, " ").trim().replace(/\s+/g, " "),
  ).slice(0, MAX_QUERY_LENGTH);
  const text = characters.join("");
  if (text === "") return { kind: "none" };
  return characters.length < MIN_QUERY_LENGTH ? { kind: "too_short", text } : { kind: "ok", text };
}

/** The page number from the address: a whole number from 1, otherwise 1. */
export function parsePageNumber(raw: unknown): number {
  if (typeof raw !== "string" || !/^[1-9]\d{0,3}$/.test(raw)) return 1;
  return Math.min(Number(raw), MAX_PAGE);
}

/**
 * The address of each kind of searchable record. Every searchable type must
 * be here: the type makes adding one to the search index fail to compile
 * until it has an entry. A kind with no read page gives undefined, and the
 * search repository leaves such records out.
 */
const RESULT_PATHS: Readonly<
  Record<SearchableEntityType, (slug: string, subtype: string | null) => string | undefined>
> = {
  vendor: CATALOGUE_PATHS.vendor,
  tool: CATALOGUE_PATHS.tool,
  instance: CATALOGUE_PATHS.instance,
  capability: CATALOGUE_PATHS.capability,
  product_team_service: CATALOGUE_PATHS.productTeamService,
  business_unit: CATALOGUE_PATHS.businessUnit,
  ownership_level: () => undefined,
  page: (slug, subtype) =>
    subtype === "policy"
      ? CONTENT_PATHS.policy(slug)
      : subtype === "guidance" || subtype === "service_guide"
        ? CONTENT_PATHS.guidance(slug)
        : undefined,
};

/**
 * Every kind of result, in the order the filter lists them. These are the
 * values of the search_index view's kind column. The filter's choices are made
 * from this list, so a kind added here appears in the filter.
 */
export const RESULT_KINDS = [
  "vendor",
  "tool",
  "instance",
  "capability",
  "product_team_service",
  "business_unit",
  "policy",
  "guidance",
  "service_guide",
] as const;

/** What a result is, for the label beside it. Pages are told apart by their page type. */
export type ResultKind = (typeof RESULT_KINDS)[number];

/** The values each filter accepts, in the order they are listed. */
const FILTER_VALUES: Readonly<Record<SearchFilterName, readonly string[]>> = {
  kind: RESULT_KINDS,
};

/**
 * The filters on the search page, in the order they are shown. `name` is the
 * repository's filter, `param` is the address parameter and `values` are the
 * values it accepts, in the order they are listed. A new filter is a new entry
 * here and in the repository, and the presenter's labels for it.
 */
export const SEARCH_FILTERS: readonly {
  readonly name: SearchFilterName;
  readonly param: string;
  readonly values: readonly string[];
}[] = [{ name: "kind", param: "type", values: FILTER_VALUES.kind }];

/**
 * The filters chosen in the address. A value that is not one the filter
 * accepts, or one repeated, is left out, so the search is not filtered by it.
 */
export function parseSearchFilters(params: Readonly<Record<string, unknown>>): SearchFilters {
  return Object.fromEntries(
    SEARCH_FILTERS.flatMap(({ name, param, values }) => {
      const chosen = values.find((value) => value === params[param]);
      return chosen === undefined ? [] : [[name, chosen]];
    }),
  );
}

export interface SearchResult {
  readonly kind: ResultKind;
  readonly title: string;
  /** The title with matches between MATCH_START and MATCH_END. */
  readonly titleMarked: string;
  readonly href: string;
  /** The extract with matches between MATCH_START and MATCH_END, or empty. */
  readonly snippet: string;
}

export interface FilterCount {
  readonly value: string;
  readonly count: number;
}

export interface SearchResults {
  readonly total: number;
  /** The page of results shown, from 1. */
  readonly page: number;
  readonly pageSize: number;
  readonly results: readonly SearchResult[];
  /** The filters the results were limited by. */
  readonly filters: SearchFilters;
  /**
   * For each filter, how many results each of its values would give, with the
   * other filters applied. Only values that have some, in the filter's order.
   */
  readonly facets: Readonly<Record<SearchFilterName, readonly FilterCount[]>>;
}

export interface SearchService {
  /**
   * Searches for a query that has passed parseSearchQuery, and returns one
   * page of results, limited by the filters given.
   */
  search(query: string, page: number, filters?: SearchFilters): Promise<SearchResults>;
}

export type SearchRepositories = Pick<Repositories, "search">;

export function createSearchService({ search }: SearchRepositories): SearchService {
  return {
    async search(query, page, filters = {}) {
      const found = await search.search(query, {
        limit: RESULTS_PER_PAGE,
        offset: (page - 1) * RESULTS_PER_PAGE,
        filters,
      });
      const results = found.hits.flatMap((hit): SearchResult[] => {
        const kind = RESULT_KINDS.find((known) => known === hit.kind);
        const href = RESULT_PATHS[hit.entityType](hit.slug, hit.subtype);
        if (kind === undefined || href === undefined) return [];
        return [
          { kind, title: hit.title, titleMarked: hit.titleMarked, href, snippet: hit.snippet },
        ];
      });
      const facets = byFilter((name) => {
        const totals = new Map(found.facets[name].map(({ value, total }) => [value, total]));
        return FILTER_VALUES[name].flatMap((value) => {
          const count = totals.get(value) ?? 0;
          return count > 0 ? [{ value, count }] : [];
        });
      });
      return {
        total: found.total,
        page,
        pageSize: RESULTS_PER_PAGE,
        results,
        filters,
        facets,
      };
    },
  };
}
