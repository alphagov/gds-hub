import { Router } from "express";
import type { Renderer } from "../lib/render.js";
import { presentSearch } from "../presenters/search.js";
import {
  parsePageNumber,
  parseSearchQuery,
  RESULTS_PER_PAGE,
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
    const run = async (): Promise<void> => {
      if (query.kind === "ok") {
        const pageNumber = parsePageNumber(req.query.page);
        const results = await search.search(query.text, pageNumber);
        const lastPage = Math.max(1, Math.ceil(results.total / RESULTS_PER_PAGE));
        if (pageNumber > lastPage) {
          // Past the last page: go to the last one rather than show an empty list.
          const last = new URLSearchParams({
            q: query.text,
            ...(lastPage > 1 ? { page: String(lastPage) } : {}),
          });
          res.redirect(302, `${SECTIONS.search.path}?${last.toString()}`);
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
