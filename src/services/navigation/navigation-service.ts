import type {
  CapabilityRecord,
  PageRecord,
  ServiceDirectory,
  ToolRecord,
} from "../../repositories/index.js";
import type { CatalogueService } from "../catalogue/catalogue-service.js";
import type { CapabilityGroup } from "../catalogue/ordering.js";
import type { ContentService } from "../content/content-service.js";

/** What the left-hand contents lists under each section of the site. */
export interface NavigationData {
  readonly tools: readonly ToolRecord[];
  readonly groups: readonly CapabilityGroup<CapabilityRecord>[];
  readonly directory: ServiceDirectory;
  readonly policies: readonly PageRecord[];
  readonly guidance: readonly PageRecord[];
}

/** Loads the pages the left-hand contents lists, which every page shows. */
export interface NavigationService {
  load(): Promise<NavigationData>;
}

export interface NavigationOptions {
  /**
   * How long, in milliseconds, one read is reused. Zero reads every time,
   * which is what the tests and local development want, so an edit shows
   * straight away.
   */
  readonly cacheMs?: number;
}

export function createNavigationService(
  catalogue: CatalogueService,
  content: ContentService,
  { cacheMs = 0 }: NavigationOptions = {},
): NavigationService {
  const read = async (): Promise<NavigationData> => {
    const [tools, groups, directory, policies, guidance] = await Promise.all([
      catalogue.tools(),
      catalogue.capabilityGroups(),
      catalogue.serviceDirectory(),
      content.pages("policies"),
      content.pages("guidance"),
    ]);
    return { tools, groups, directory, policies, guidance };
  };

  let cached: { readonly at: number; readonly data: Promise<NavigationData> } | undefined;

  return {
    load: () => {
      if (cacheMs <= 0) return read();
      const now = Date.now();
      if (cached === undefined || now - cached.at >= cacheMs) {
        const data = read();
        // A failed read isn't kept, so the next page tries again.
        data.catch(() => {
          if (cached?.data === data) cached = undefined;
        });
        cached = { at: now, data };
      }
      return cached.data;
    },
  };
}
