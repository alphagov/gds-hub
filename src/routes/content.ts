import { Router, type Request } from "express";
import type { Renderer } from "../lib/render.js";
import { presentContentListing, presentContentPage } from "../presenters/pages.js";
import type { ContentSection, ContentService } from "../services/content/content-service.js";
import { CONTENT_ROUTES, SECTIONS } from "../site-map.js";
import type { ContentListingViewModel, ContentPageViewModel } from "../view-models.js";
import {
  identifierFrom,
  recordHistoryOf,
  page,
  withRecordHistory,
  type RecordHistoryLookup,
} from "./route-helpers.js";

/** The policies and guidance read pages: a listing and a page for each. */
export function contentRouter(
  renderer: Renderer,
  content: ContentService,
  history?: RecordHistoryLookup,
): Router {
  const router = Router();

  function listing(section: ContentSection): (req: Request) => Promise<ContentListingViewModel> {
    return async () => presentContentListing(section, await content.pages(section));
  }

  function detail(
    section: ContentSection,
  ): (req: Request) => Promise<ContentPageViewModel | undefined> {
    return async (req) => {
      const slug = identifierFrom(req, "slug");
      if (slug === undefined) return undefined;
      const [found, recordHistory] = await Promise.all([
        content.page(section, slug),
        recordHistoryOf(history, "page", slug),
      ]);
      if (found === undefined) return undefined;
      return withRecordHistory(presentContentPage(section, found), recordHistory);
    };
  }

  router.get(
    SECTIONS.policies.path,
    page(renderer, "pages/content-listing.njk", listing("policies")),
  );
  router.get(CONTENT_ROUTES.policy, page(renderer, "pages/content-page.njk", detail("policies")));
  router.get(
    SECTIONS.guidance.path,
    page(renderer, "pages/content-listing.njk", listing("guidance")),
  );
  router.get(CONTENT_ROUTES.guidance, page(renderer, "pages/content-page.njk", detail("guidance")));

  return router;
}
