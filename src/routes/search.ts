import { Router } from "express";
import type { Renderer } from "../lib/render.js";
import { presentSearch, resultsPath } from "../presenters/search.js";
import {
  parsePageNumber,
  parseSearchFilters,
  parseSearchQuery,
  RESULTS_PER_PAGE,
  SEARCH_FILTERS,
} from "../services/search/search-service.js";
import type { SearchService } from "../services/search/search-service.js";
import { SECTIONS } from "../site-map.js";

/**
 * The search page: GET /search?q=words&page=2. A search is a read, so it is a
 * GET and can be bookmarked, but it is never cached: it is a response to
 * what the person typed.
 */
export function searchRouter(renderer: Renderer, search: SearchService): Router {
  const router = Router();

  router.get(SECTIONS.search.path, (req, res, next) => {
    res.set("Cache-Control", "no-store");
    const query = parseSearchQuery(req.query.q);
    const filters = parseSearchFilters(req.query);
    const typed = query.kind === "none" ? "" : query.text;
    const pageNumber = parsePageNumber(req.query.page);
    const run = async (): Promise<void> => {
      // A filter left at "All", or with a value that isn't one, is left out of the address.
      if (SEARCH_FILTERS.some(({ name, param }) => param in req.query && !(name in filters))) {
        res.redirect(302, resultsPath(typed, pageNumber, filters));
        return;
      }
      // With a filter chosen and nothing typed, the page lists everything of that kind.
      const browsing = query.kind === "none" && Object.keys(filters).length > 0;
      if (query.kind === "ok" || browsing) {
        const results = await search.search(typed, pageNumber, filters);
        const lastPage = Math.max(1, Math.ceil(results.total / RESULTS_PER_PAGE));
        if (pageNumber > lastPage) {
          // Past the last page: go to the last one rather than show an empty list.
          res.redirect(302, resultsPath(typed, lastPage, filters));
          return;
        }
        await renderer.render(res, "pages/search.njk", presentSearch(query, results));
      } else {
        // Nothing typed is the form on its own. Too short is an error, and is not searched.
        const status = query.kind === "too_short" ? 400 : 200;
        await renderer.render(res, "pages/search.njk", presentSearch(query, undefined), status);
      }
    };
    run().catch(next);
  });

  return router;
}
