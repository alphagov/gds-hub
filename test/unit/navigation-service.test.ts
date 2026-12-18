import { afterEach, describe, expect, it, vi } from "vitest";
import { createNavigationService } from "../../src/services/navigation/navigation-service.js";
import { fakeCatalogue } from "./catalogue-fixtures.js";
import { fakeContent } from "./content-fixtures.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("navigation service", () => {
  function setup(cacheMs?: number) {
    const catalogue = fakeCatalogue();
    const content = fakeContent();
    const spies = {
      tools: vi.spyOn(catalogue, "tools"),
      capabilityGroups: vi.spyOn(catalogue, "capabilityGroups"),
      serviceDirectory: vi.spyOn(catalogue, "serviceDirectory"),
      pages: vi.spyOn(content, "pages"),
    };
    return {
      service: createNavigationService(
        catalogue,
        content,
        cacheMs === undefined ? {} : { cacheMs },
      ),
      spies,
    };
  }

  it("reads what every section lists", async () => {
    const { service, spies } = setup();

    const data = await service.load();

    expect(data.tools.length).toBeGreaterThan(0);
    expect(data.groups.length).toBeGreaterThan(0);
    expect(data.directory.businessUnits.length).toBeGreaterThan(0);
    expect(spies.pages).toHaveBeenCalledWith("policies");
    expect(spies.pages).toHaveBeenCalledWith("guidance");
  });

  it("reads again every time when it is not caching", async () => {
    const { service, spies } = setup();

    await service.load();
    await service.load();

    expect(spies.tools).toHaveBeenCalledTimes(2);
  });

  it("reuses one read until the cache time has passed", async () => {
    vi.useFakeTimers();
    const { service, spies } = setup(1000);

    await service.load();
    await service.load();
    expect(spies.tools).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1001);
    await service.load();
    expect(spies.tools).toHaveBeenCalledTimes(2);
  });

  it("doesn't keep a failed read", async () => {
    const catalogue = fakeCatalogue();
    const failing = vi.spyOn(catalogue, "tools").mockRejectedValueOnce(new Error("down"));
    const service = createNavigationService(catalogue, fakeContent(), { cacheMs: 1000 });

    await expect(service.load()).rejects.toThrow("down");
    await expect(service.load()).resolves.toBeDefined();
    expect(failing).toHaveBeenCalledTimes(2);
  });
});
