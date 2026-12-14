import { and, asc, desc, inArray, ne, or, sql } from "drizzle-orm";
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
  /** The record's slug, or its key where it has no slug. */
  readonly slug: string;
  readonly title: string;
  readonly summary: string | null;
  /** A short extract of the record's text, with matched words between MATCH_START and MATCH_END. */
  readonly snippet: string;
}

export interface SearchPage {
  /** How many records match, across every page of results. */
  readonly total: number;
  readonly hits: readonly SearchHit[];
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
   * policies or guidance) are left out.
   */
  search(query: string, options: { limit: number; offset: number }): Promise<SearchPage>;
}

export function createSearchRepository(executor: Executor): SearchRepository {
  return {
    async search(query, { limit, offset }) {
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
      // A match in a title counts a little, so it is not ranked below nothing at all.
      const rank = sql<number>`ts_rank_cd(${searchIndex.searchVector}, ${tsquery}) + ${
        inTitle === undefined ? sql`0` : sql`(CASE WHEN ${inTitle} THEN 0.01 ELSE 0 END)`
      }`;
      const matches = and(
        or(sql`${searchIndex.searchVector} @@ ${tsquery}`, inTitle),
        ne(searchIndex.entityType, "ownership_level"),
        or(
          ne(searchIndex.entityType, "page"),
          inArray(searchIndex.entitySubtype, [...LINKABLE_PAGE_TYPES]),
        ),
      );
      try {
        // The page of results is cut first, in a subquery, so ts_headline,
        // which reads each record's text, only runs for the rows shown.
        const ranked = executor
          .select({
            entityType: searchIndex.entityType,
            entityId: searchIndex.entityId,
            subtype: searchIndex.entitySubtype,
            slug: searchIndex.slug,
            title: searchIndex.title,
            summary: searchIndex.summary,
            snippetSource: searchIndex.snippetSource,
            rank: rank.as("rank"),
          })
          .from(searchIndex)
          .where(matches)
          .orderBy(
            desc(rank),
            asc(searchIndex.title),
            asc(searchIndex.entityType),
            asc(searchIndex.entityId),
          )
          .limit(limit)
          .offset(offset)
          .as("ranked");

        const [hits, [counted]] = await Promise.all([
          executor
            .select({
              entityType: ranked.entityType,
              entityId: ranked.entityId,
              subtype: ranked.subtype,
              slug: ranked.slug,
              title: ranked.title,
              summary: ranked.summary,
              snippet: sql<string>`ts_headline('english', ${ranked.snippetSource}, ${tsquery}, ${HEADLINE_OPTIONS})`,
            })
            .from(ranked)
            .orderBy(
              desc(ranked.rank),
              asc(ranked.title),
              asc(ranked.entityType),
              asc(ranked.entityId),
            ),
          executor
            .select({ total: sql<number>`count(*)::int` })
            .from(searchIndex)
            .where(matches),
        ]);
        return { total: counted?.total ?? 0, hits };
      } catch (error) {
        throw toRepositoryError(error, "search_index", "read");
      }
    },
  };
}
