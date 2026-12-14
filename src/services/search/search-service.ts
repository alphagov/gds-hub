import type { Repositories, SearchableEntityType, SearchHit } from "../../repositories/index.js";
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

/** What a result is, for the label beside it. Pages are told apart by their page type. */
export type ResultKind =
  | Exclude<SearchableEntityType, "page" | "ownership_level">
  | "policy"
  | "guidance"
  | "service_guide";

function kindOf(hit: SearchHit): ResultKind | undefined {
  if (hit.entityType === "ownership_level") return undefined;
  if (hit.entityType !== "page") return hit.entityType;
  return hit.subtype === "policy" || hit.subtype === "guidance" || hit.subtype === "service_guide"
    ? hit.subtype
    : undefined;
}

export interface SearchResult {
  readonly kind: ResultKind;
  readonly title: string;
  readonly href: string;
  /** The extract with matches between MATCH_START and MATCH_END, or empty. */
  readonly snippet: string;
}

export interface SearchResults {
  readonly total: number;
  /** The page of results shown, from 1. */
  readonly page: number;
  readonly pageSize: number;
  readonly results: readonly SearchResult[];
}

export interface SearchService {
  /** Searches for a query that has passed parseSearchQuery, and returns one page of results. */
  search(query: string, page: number): Promise<SearchResults>;
}

export type SearchRepositories = Pick<Repositories, "search">;

export function createSearchService({ search }: SearchRepositories): SearchService {
  return {
    async search(query, page) {
      const found = await search.search(query, {
        limit: RESULTS_PER_PAGE,
        offset: (page - 1) * RESULTS_PER_PAGE,
      });
      const results = found.hits.flatMap((hit): SearchResult[] => {
        const kind = kindOf(hit);
        const href = RESULT_PATHS[hit.entityType](hit.slug, hit.subtype);
        if (kind === undefined || href === undefined) return [];
        return [{ kind, title: hit.title, href, snippet: hit.snippet }];
      });
      return { total: found.total, page, pageSize: RESULTS_PER_PAGE, results };
    },
  };
}
