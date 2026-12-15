import { and, asc, desc, eq, inArray, ne, or, sql, type SQLWrapper } from "drizzle-orm";
import { searchIndex, type SearchableEntityType } from "../db/schema/index.js";
import { toRepositoryError } from "./errors.js";
import type { Executor } from "./executor.js";

export type { SearchableEntityType };

/** The page types that have a read page, so a result for one can be linked to. */
export const LINKABLE_PAGE_TYPES = ["policy", "guidance", "service_guide"] as const;

/** Marks the start and end of a matched word in a snippet. Never HTML: the presenter splits on them. */
export const MATCH_START = "\uE000";
export const MATCH_END = "\uE001";

const HEADLINE_OPTIONS = `StartSel=${MATCH_START}, StopSel=${MATCH_END}, MaxWords=30, MinWords=15, MaxFragments=1, ShortWord=2`;

const TITLE_HEADLINE_OPTIONS = `StartSel=${MATCH_START}, StopSel=${MATCH_END}, HighlightAll=true`;

/** The text without the two marker characters, so stored text can't fake a match. */
const unmarked = (text: SQLWrapper) =>
  sql<string>`translate(${text}, ${`${MATCH_START}${MATCH_END}`}::text, '')`;

const MAX_WORDS = 8;

/**
 * The words of a plain query: letters and digits only, so they are safe to put
 * in a tsquery or a LIKE pattern. Undefined when the query uses web search
 * syntax (quotes, OR, a minus sign) that must keep its own meaning, or has no
 * words.
 */
export function plainWords(query: string): string[] | undefined {
  if (/["]|(^|\s)-|(^|\s)or(\s|$)/i.test(query)) return undefined;
  const words = query.match(/[\p{L}\p{N}]+/gu)?.slice(0, MAX_WORDS) ?? [];
  return words.length === 0 ? undefined : words;
}

/**
 * The words as a tsquery in which each one also matches the start of longer
 * words ("cha" finds "chat" and "change"), or undefined when plainWords is.
 */
export function prefixQuery(query: string): string | undefined {
  return plainWords(query)
    ?.map((word) => `${word}:*`)
    .join(" & ");
}

export interface SearchHit {
  readonly entityType: SearchableEntityType;
  readonly entityId: number;
  /** A page's page_type. Null for other records. */
  readonly subtype: string | null;
  /** What the record is: its entity type, or for a page its page type. */
  readonly kind: string;
  /** The record's slug, or its key where it has no slug. */
  readonly slug: string;
  readonly title: string;
  /** The title with matched words between MATCH_START and MATCH_END. */
  readonly titleMarked: string;
  readonly summary: string | null;
  /** A short extract of the record's text, with matched words between MATCH_START and MATCH_END. */
  readonly snippet: string;
}

/**
 * The filters a search can take. Each is a column of the view whose values the
 * results can be limited to. A new filter is a new column here.
 */
const FILTER_COLUMNS = { kind: searchIndex.kind } as const;

export type SearchFilterName = keyof typeof FILTER_COLUMNS;
export const SEARCH_FILTER_NAMES = Object.keys(FILTER_COLUMNS) as [
  SearchFilterName,
  ...SearchFilterName[],
];

/** One value for each filter, made from the filter's name. */
export function byFilter<T>(make: (name: SearchFilterName) => T): Record<SearchFilterName, T> {
  return Object.fromEntries(SEARCH_FILTER_NAMES.map((name) => [name, make(name)])) as Record<
    SearchFilterName,
    T
  >;
}

/** The value chosen for each filter. A filter that is not there is not applied. */
export type SearchFilters = Readonly<Partial<Record<SearchFilterName, string>>>;

/** How many records have one value of a filter. */
export interface FacetCount {
  readonly value: string;
  readonly total: number;
}

export interface SearchPage {
  /** How many records match (and have the chosen values, if any), across every page of results. */
  readonly total: number;
  readonly hits: readonly SearchHit[];
  /**
   * For each filter, how many records have each value, with the other filters
   * applied but not this one, so the choices show what each would give.
   */
  readonly facets: Readonly<Record<SearchFilterName, readonly FacetCount[]>>;
}

/** Searches the search_index view. */
export interface SearchRepository {
  /**
   * The records that match the words in `query`, best match first: a match in
   * a title or name ranks above one in a summary, and a summary above the
   * body. `query` is parsed like a web search. Each plain word also matches
   * the start of longer words, and a title or name also matches a word typed
   * from its middle or close to it (a small typo). Any text is safe. Records
   * with no read page to link to (ownership levels, and pages that are not
   * policies or guidance) are left out. With `filters`, only records with
   * those values are returned and counted in `total`. With an empty `query`
   * (browsing) every record is a match, in title order, so `filters` lists
   * everything of one kind.
   */
  search(
    query: string,
    options: { limit: number; offset: number; filters?: SearchFilters },
  ): Promise<SearchPage>;
}

export function createSearchRepository(executor: Executor): SearchRepository {
  return {
    async search(query, { limit, offset, filters = {} }) {
      // No words: browse. Every record matches, and there is nothing to rank or mark.
      const browsing = query.trim() === "";
      // A whole-word match as a web search would find it, or every word matching the start of a word.
      const words = plainWords(query);
      const prefixed = prefixQuery(query);
      const tsquery =
        prefixed === undefined
          ? sql`websearch_to_tsquery('english', ${query})`
          : sql`(websearch_to_tsquery('english', ${query}) || to_tsquery('english', ${prefixed}))`;
      // Full-text search does the work: whole words with stemming, and word
      // starts, over the title, summary and body, all through the GIN indexes.
      // Only names and titles also use trigrams (pg_trgm), for a word typed
      // from the middle or with a small slip. Both are indexed, so nothing
      // here scans a table.
      const inTitle =
        words === undefined
          ? undefined
          : and(
              ...words.map(
                (word) =>
                  sql`(${searchIndex.title} ILIKE ${`%${word}%`} OR ${word}::text <% ${searchIndex.title})`,
              ),
            );
      // A record with every typed word in its title or name ranks above any
      // that matches only in its text: the text score is scaled to under 1
      // (normalisation 32) and a title match adds 1. Words typed from the
      // middle of a title count, not only word starts.
      // Browsing ranks nothing. The cast matters: a bare 0 in ORDER BY is a column position, which fails.
      const rank = browsing
        ? sql<number>`0::real`
        : sql<number>`ts_rank_cd(${searchIndex.searchVector}, ${tsquery}, 32) + ${
            inTitle === undefined ? sql`0` : sql`(CASE WHEN ${inTitle} THEN 1 ELSE 0 END)`
          }`;
      const matches = and(
        browsing ? undefined : or(sql`${searchIndex.searchVector} @@ ${tsquery}`, inTitle),
        ne(searchIndex.entityType, "ownership_level"),
        or(
          ne(searchIndex.entityType, "page"),
          inArray(searchIndex.entitySubtype, [...LINKABLE_PAGE_TYPES]),
        ),
      );
      /** The records that match, with the chosen value of every filter but `except`. */
      const matchesWith = (except?: SearchFilterName) =>
        and(
          matches,
          ...SEARCH_FILTER_NAMES.flatMap((name) => {
            const value = filters[name];
            return name === except || value === undefined ? [] : [eq(FILTER_COLUMNS[name], value)];
          }),
        );
      const chosen = matchesWith();
      try {
        // The page of results is cut first, in a subquery, so ts_headline,
        // which reads each record's text, only runs for the rows shown.
        const ranked = executor
          .select({
            entityType: searchIndex.entityType,
            entityId: searchIndex.entityId,
            subtype: searchIndex.entitySubtype,
            kind: searchIndex.kind,
            slug: searchIndex.slug,
            title: searchIndex.title,
            summary: searchIndex.summary,
            snippetSource: searchIndex.snippetSource,
            rank: rank.as("rank"),
          })
          .from(searchIndex)
          .where(chosen)
          .orderBy(
            desc(rank),
            asc(searchIndex.title),
            asc(searchIndex.entityType),
            asc(searchIndex.entityId),
          )
          .limit(limit)
          .offset(offset)
          .as("ranked");

        const [hits, ...counted] = await Promise.all([
          executor
            .select({
              entityType: ranked.entityType,
              entityId: ranked.entityId,
              subtype: ranked.subtype,
              kind: ranked.kind,
              slug: ranked.slug,
              title: ranked.title,
              titleMarked: browsing
                ? unmarked(ranked.title)
                : sql<string>`ts_headline('english', ${unmarked(ranked.title)}, ${tsquery}, ${TITLE_HEADLINE_OPTIONS})`,
              summary: ranked.summary,
              snippet: browsing
                ? sql<string>`left(coalesce(${unmarked(ranked.snippetSource)}, ''), 200)`
                : sql<string>`ts_headline('english', ${unmarked(ranked.snippetSource)}, ${tsquery}, ${HEADLINE_OPTIONS})`,
            })
            .from(ranked)
            .orderBy(
              desc(ranked.rank),
              asc(ranked.title),
              asc(ranked.entityType),
              asc(ranked.entityId),
            ),
          ...SEARCH_FILTER_NAMES.map((name) =>
            executor
              .select({ value: FILTER_COLUMNS[name], total: sql<number>`count(*)::int` })
              .from(searchIndex)
              .where(matchesWith(name))
              .groupBy(FILTER_COLUMNS[name]),
          ),
        ]);
        const facets = byFilter((name) => counted[SEARCH_FILTER_NAMES.indexOf(name)] ?? []);
        // Every filter's counts already have the other filters applied, so one
        // of them gives the total once its own value is applied: there is no
        // second count over the same matches.
        const [first] = SEARCH_FILTER_NAMES;
        const total = facets[first]
          .filter((row) => filters[first] === undefined || row.value === filters[first])
          .reduce((sum, row) => sum + row.total, 0);
        return { total, hits, facets };
      } catch (error) {
        throw toRepositoryError(error, "search_index", "read");
      }
    },
  };
}
