import { imageContentType, imagePathFromUrl } from "../../content-sync/images.js";
import { MAX_IMAGE_BYTES } from "../../content-sync/manifest.js";
import { ObjectStoreError, type ContentObjectStore } from "../../content-sync/object-store.js";

// Finds the images the content sync copied to the private assets bucket, for
// the route that serves them. It is the only reader of the bucket in the app,
// and it looks only at addresses that match the manifest's image-path
// pattern, so nothing but an image's path is ever turned into a key.

export interface ContentAsset {
  readonly body: Buffer;
  /** From the image's extension, never from anything stored with the object. */
  readonly contentType: string;
}

export interface ContentAssetService {
  /**
   * The image at the part of the address after /content-assets/, or undefined
   * if that isn't an image's address or the bucket has no such image. Rejects
   * if the bucket can't be read.
   */
  find(rest: string): Promise<ContentAsset | undefined>;
}

export function createContentAssetService(
  store: Pick<ContentObjectStore, "get">,
): ContentAssetService {
  return {
    async find(rest) {
      const path = imagePathFromUrl(rest);
      const contentType = path === undefined ? undefined : imageContentType(path);
      if (path === undefined || contentType === undefined) return undefined;
      try {
        const { body } = await store.get(path, MAX_IMAGE_BYTES);
        return { body, contentType };
      } catch (error) {
        // Not there, or too large to be one the sync would have copied.
        if (error instanceof ObjectStoreError && error.kind !== "failed") return undefined;
        throw error;
      }
    },
  };
}
