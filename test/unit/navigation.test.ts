import { describe, expect, it } from "vitest";
import { serviceNavigation, type NavigationItem } from "../../src/lib/navigation.js";
import { HOME_PATH, SECTION_LIST, SECTIONS, type SectionKey } from "../../src/site-map.js";

function itemFor(path: string, name: string, section?: SectionKey): NavigationItem {
  const item = serviceNavigation(path, section).find((entry) => entry.text === name);
  if (!item) throw new Error(`no navigation item called ${name}`);
  return item;
}

const { tools, policies, services } = SECTIONS;

describe("serviceNavigation", () => {
  it("lists every section in order, except search, which is a box on every page", () => {
    const listed = serviceNavigation(HOME_PATH).map(({ text, href }) => ({ text, href }));

    expect(listed).toEqual(
      SECTION_LIST.filter(({ path }) => path !== SECTIONS.search.path).map(({ name, path }) => ({
        text: name,
        href: path,
      })),
    );
    expect(listed).toHaveLength(5);
  });

  it("marks nothing on the home page", () => {
    for (const item of serviceNavigation(HOME_PATH)) {
      expect(item.current).toBe(false);
      expect(item.active).toBe(false);
    }
  });

  it("marks the section as current on its own page", () => {
    expect(itemFor(tools.path, tools.name)).toMatchObject({ current: true, active: false });
    expect(itemFor(`${tools.path}/`, tools.name)).toMatchObject({ current: true, active: false });
  });

  it("marks the section as active on a page inside it", () => {
    const item = itemFor(`${tools.path}/example`, tools.name);

    expect(item).toMatchObject({ current: false, active: true });
  });

  it("marks the section whatever the letter case of the address", () => {
    const upper = tools.path.toUpperCase();

    expect(itemFor(upper, tools.name)).toMatchObject({ current: true, active: false });
    expect(itemFor(`${upper}/Example`, tools.name)).toMatchObject({ current: false, active: true });
  });

  it("only marks one item at a time", () => {
    const marked = serviceNavigation(`${policies.path}/example`).filter(
      (item) => item.current || item.active,
    );

    expect(marked.map((item) => item.text)).toEqual([policies.name]);
  });

  it("does not treat a path that only starts with the same letters as inside the section", () => {
    const item = itemFor(`${tools.path}mith`, tools.name);

    expect(item).toMatchObject({ current: false, active: false });
  });

  describe("with the page's section given", () => {
    it("marks that section as active on a page whose address is outside it", () => {
      expect(itemFor("/instances/example", tools.name, "tools")).toMatchObject({
        current: false,
        active: true,
      });
    });

    it("marks no other section", () => {
      const marked = serviceNavigation("/business-units/example", "services").filter(
        (item) => item.current || item.active,
      );

      expect(marked.map((item) => item.text)).toEqual([services.name]);
    });

    it("still marks the section as current on its own page", () => {
      expect(itemFor(tools.path, tools.name, "tools")).toMatchObject({
        current: true,
        active: false,
      });
    });

    it("takes the given section over the one the address is in", () => {
      expect(itemFor(`${tools.path}/example`, tools.name, "services")).toMatchObject({
        current: false,
        active: false,
      });
      expect(itemFor(`${tools.path}/example`, services.name, "services")).toMatchObject({
        current: false,
        active: true,
      });
    });
  });
});
