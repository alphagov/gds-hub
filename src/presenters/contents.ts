import type { CapabilityGroup } from "../services/catalogue/ordering.js";
import type { NavigationData } from "../services/navigation/navigation-service.js";
import {
  CATALOGUE_PATHS,
  CONTENT_PATHS,
  CONTENTS_LABEL,
  SECTION_KEYS,
  SECTIONS,
  type SectionKey,
} from "../site-map.js";
import type {
  CapabilityGroupViewModel,
  ContentsGroup,
  ContentsItem,
  ContentsViewModel,
} from "../view-models.js";
import { linkItem } from "./format.js";
import { NOT_IN_A_BUSINESS_UNIT } from "./organisation.js";

/** The heading for capabilities that have no group. */
export const UNGROUPED_CAPABILITIES = "Other capabilities";

/** A capability as the contents and capability lists need it. */
export interface ListedCapability {
  readonly id: number;
  readonly key: string;
  readonly name: string;
  readonly description: string | null;
  readonly groupName: string | null;
  readonly weight: number | null;
  readonly hideInNavigation: boolean;
}

/** The capability groups from the catalogue service. */
export type NavigationGroups = readonly CapabilityGroup<ListedCapability>[];

/** The section a path is the page of, with or without a trailing slash. */
function normalised(path: string): string {
  return path.replace(/\/+$/, "").toLowerCase();
}

/** The groups listed under a section, from what the navigation service loaded. */
function groupsOf(key: SectionKey, data: NavigationData): ContentsGroup[] {
  const item = (text: string, href: string): ContentsItem => ({ text, href, current: false });
  switch (key) {
    case "tools":
      return [
        {
          name: null,
          items: data.tools.map((tool) => item(tool.name, CATALOGUE_PATHS.tool(tool.slug))),
        },
      ];
    case "capabilities":
      return data.groups.map((group) => ({
        name: group.name ?? UNGROUPED_CAPABILITIES,
        items: group.capabilities.map((capability) =>
          item(capability.name, CATALOGUE_PATHS.capability(capability.key)),
        ),
      }));
    case "services": {
      const units = data.directory.businessUnits
        .filter((unit) => unit.productTeamServices.length > 0)
        .map((unit) => ({
          name: unit.name,
          items: unit.productTeamServices.map((team) =>
            item(team.name, CATALOGUE_PATHS.productTeamService(team.slug)),
          ),
        }));
      const unassigned = data.directory.unassigned;
      return unassigned.length === 0
        ? units
        : [
            ...units,
            {
              name: NOT_IN_A_BUSINESS_UNIT,
              items: unassigned.map((team) =>
                item(team.name, CATALOGUE_PATHS.productTeamService(team.slug)),
              ),
            },
          ];
    }
    case "policies":
      return [
        {
          name: null,
          items: data.policies.map((page) => item(page.title, CONTENT_PATHS.policy(page.slug))),
        },
      ];
    case "guidance":
      return [
        {
          name: null,
          items: data.guidance.map((page) => item(page.title, CONTENT_PATHS.guidance(page.slug))),
        },
      ];
    case "search":
      return [];
  }
}

/**
 * The left-hand contents shown on the catalogue and content pages: every
 * section of the site with its pages listed, the one the page belongs to
 * open. `path` is the page's own address, so its entry is marked as the
 * current page. Undefined when the page belongs to no section.
 */
export function presentContents(
  data: NavigationData,
  section: SectionKey,
  path: string | undefined,
): ContentsViewModel | undefined {
  if (section === "search") return undefined;
  const here = path === undefined ? undefined : normalised(path);
  return {
    label: CONTENTS_LABEL,
    sections: SECTION_KEYS.filter((key) => key !== "search").map((key) => {
      const { name, path: href } = SECTIONS[key];
      return {
        name,
        href,
        current: here === href,
        open: key === section,
        groups: groupsOf(key, data).map((group) => ({
          ...group,
          items: group.items.map((entry) => ({
            ...entry,
            current: normalised(entry.href) === here,
          })),
        })),
      };
    }),
  };
}

/** The capability groups for the home and capabilities pages, with descriptions. */
export function capabilityGroupList(groups: NavigationGroups): CapabilityGroupViewModel[] {
  return groups.map((group) => ({
    name: group.name ?? UNGROUPED_CAPABILITIES,
    capabilities: group.capabilities.map((capability) =>
      linkItem(capability.name, CATALOGUE_PATHS.capability(capability.key), capability.description),
    ),
  }));
}
