import { describe, expect, it } from "vitest";
import { ObjectStoreError } from "../../src/content-sync/object-store.js";
import { createContentAssetService } from "../../src/services/content-sync/content-asset-service.js";
import { imageBytes, MemoryAssets } from "./content-sync/fixtures.js";

describe("the content asset service", () => {
  const assets = new MemoryAssets();
  const service = createContentAssetService(assets);

  it("finds an image by its address, with the type its extension gives", async () => {
    await assets.put("images/policies/chart.png", imageBytes("png"), "text/html");

    expect(await service.find("policies/chart.png")).toEqual({
      body: imageBytes("png"),
      contentType: "image/png",
    });
  });

  it("finds nothing for an image the bucket doesn't have", async () => {
    expect(await service.find("policies/missing.png")).toBeUndefined();
  });

  it("never asks the bucket about an address that isn't an image's", async () => {
    const asked: string[] = [];
    const watching = createContentAssetService({
      get: (key) => {
        asked.push(key);
        return Promise.reject(new ObjectStoreError("not_found", "no"));
      },
    });

    for (const rest of ["../secret.png", "policies/../chart.png", "policies/chart.svg", ""]) {
      expect(await watching.find(rest)).toBeUndefined();
    }
    expect(asked).toEqual([]);
  });

  it("finds nothing for an object larger than any image the sync copies", async () => {
    const tooLarge = createContentAssetService({
      get: () => Promise.reject(new ObjectStoreError("too_large", "too large")),
    });
    expect(await tooLarge.find("policies/chart.png")).toBeUndefined();
  });

  it("rejects when the bucket can't be read, rather than say there is no image", async () => {
    const failing = createContentAssetService({
      get: () => Promise.reject(new ObjectStoreError("failed", "could not read")),
    });
    await expect(failing.find("policies/chart.png")).rejects.toThrow("could not read");
  });
});
