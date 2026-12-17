import { Router, type Request } from "express";
import type { Renderer } from "../lib/render.js";
import { presentCapabilities, presentCapability, presentHome } from "../presenters/capabilities.js";
import type { NavigationGroups } from "../presenters/contents.js";
import {
  presentBusinessUnit,
  presentProductTeamService,
  presentServices,
} from "../presenters/organisation.js";
import { presentInstance, presentTool, presentTools, presentVendor } from "../presenters/tools.js";
import type { CatalogueService } from "../services/catalogue/catalogue-service.js";
import type { ContentService } from "../services/content/content-service.js";
import { CATALOGUE_ROUTES, HOME_PATH, SECTIONS } from "../site-map.js";
import type { SluggedEntityType } from "../repositories/index.js";
import type { PageViewModel } from "../view-models.js";
import {
  identifierFrom,
  recordHistoryOf,
  page,
  withRecordHistory,
  type RecordHistoryLookup,
} from "./route-helpers.js";

/** The catalogue's read pages: capabilities, tools, instances, services, units and vendors. */
export function catalogueRouter(
  renderer: Renderer,
  catalogue: CatalogueService,
  content: ContentService,
  history?: RecordHistoryLookup,
): Router {
  const router = Router();

  /**
   * Loads a detail page's record and the contents. Undefined if there's no
   * such record. With `historyType`, the page also says when the record
   * was last edited and lists its changes, looked up at the same time as the record.
   */
  function detail<D, V extends PageViewModel>(
    param: "slug" | "key",
    find: (identifier: string) => Promise<D | undefined>,
    present: (found: D, groups: NavigationGroups) => V,
    historyType?: SluggedEntityType,
  ): (req: Request) => Promise<V | undefined> {
    return async (req) => {
      const identifier = identifierFrom(req, param);
      if (identifier === undefined) return undefined;
      const [found, groups, recordHistory] = await Promise.all([
        find(identifier),
        catalogue.capabilityGroups(),
        historyType === undefined ? undefined : recordHistoryOf(history, historyType, identifier),
      ]);
      if (found === undefined) return undefined;
      return withRecordHistory(present(found, groups), recordHistory);
    };
  }

  router.get(
    HOME_PATH,
    page(renderer, "pages/home.njk", async () => presentHome(await catalogue.capabilityGroups())),
  );

  router.get(
    SECTIONS.capabilities.path,
    page(renderer, "pages/capabilities.njk", async () =>
      presentCapabilities(await catalogue.capabilityGroups()),
    ),
  );

  router.get(
    CATALOGUE_ROUTES.capability,
    page(
      renderer,
      "pages/capability.njk",
      detail("key", (key) => catalogue.capability(key), presentCapability),
    ),
  );

  router.get(
    SECTIONS.tools.path,
    page(renderer, "pages/tools.njk", async () => {
      const [tools, groups] = await Promise.all([catalogue.tools(), catalogue.capabilityGroups()]);
      return presentTools(tools, groups);
    }),
  );

  router.get(
    CATALOGUE_ROUTES.tool,
    page(
      renderer,
      "pages/tool.njk",
      detail("slug", (slug) => catalogue.tool(slug), presentTool, "tool"),
    ),
  );

  router.get(
    CATALOGUE_ROUTES.instance,
    page(
      renderer,
      "pages/instance.njk",
      detail("slug", (slug) => catalogue.instance(slug), presentInstance, "instance"),
    ),
  );

  router.get(
    CATALOGUE_ROUTES.vendor,
    page(
      renderer,
      "pages/vendor.njk",
      detail("slug", (slug) => catalogue.vendor(slug), presentVendor, "vendor"),
    ),
  );

  router.get(
    SECTIONS.services.path,
    page(renderer, "pages/services.njk", async () => {
      const [directory, groups] = await Promise.all([
        catalogue.serviceDirectory(),
        catalogue.capabilityGroups(),
      ]);
      return presentServices(directory, groups);
    }),
  );

  router.get(
    CATALOGUE_ROUTES.productTeamService,
    page(renderer, "pages/product-team-service.njk", async (req) => {
      const slug = identifierFrom(req, "slug");
      if (slug === undefined) return undefined;
      const [found, groups, recordHistory] = await Promise.all([
        catalogue.productTeamService(slug),
        catalogue.capabilityGroups(),
        recordHistoryOf(history, "product_team_service", slug),
      ]);
      if (found === undefined) return undefined;
      const guides = await content.serviceGuides(found.productTeamService.id);
      return withRecordHistory(presentProductTeamService(found, groups, guides), recordHistory);
    }),
  );

  router.get(
    CATALOGUE_ROUTES.businessUnit,
    page(
      renderer,
      "pages/business-unit.njk",
      detail("key", (key) => catalogue.businessUnit(key), presentBusinessUnit),
    ),
  );

  return router;
}
