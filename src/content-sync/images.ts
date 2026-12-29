import { isImagePath } from "./manifest.js";

// The images in the content repository. The sync copies each one to the
// private assets bucket, and the app serves it at /content-assets/<path> to
// people who are signed in. The bucket is never reached any other way.

/** Where the app serves images. A page's image links point here. */
export const CONTENT_ASSETS_URL_PREFIX = "/content-assets/";

/** The folder every image is in, in the content repository and the assets bucket. */
const IMAGES_FOLDER = "images/";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

function extensionOf(path: string): string {
  return path.slice(path.lastIndexOf(".") + 1).toLowerCase();
}

/** The content type an image path's extension stands for, or undefined if it isn't an image's path. */
export function imageContentType(path: string): string | undefined {
  if (!isImagePath(path)) return undefined;
  return CONTENT_TYPES[extensionOf(path)];
}

function startsWith(body: Buffer, bytes: readonly number[], offset = 0): boolean {
  return bytes.every((byte, index) => body[offset + index] === byte);
}

const SIGNATURES: Readonly<Record<string, (body: Buffer) => boolean>> = {
  png: (body) => startsWith(body, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  jpg: (body) => startsWith(body, [0xff, 0xd8, 0xff]),
  jpeg: (body) => startsWith(body, [0xff, 0xd8, 0xff]),
  gif: (body) =>
    startsWith(body, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
    startsWith(body, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]),
  // "RIFF", four bytes of size, then "WEBP".
  webp: (body) =>
    startsWith(body, [0x52, 0x49, 0x46, 0x46]) && startsWith(body, [0x57, 0x45, 0x42, 0x50], 8),
};

/**
 * Whether a file's first bytes are those of the type its extension says, so a
 * file called .png can't be something a browser would treat as another type.
 */
export function imageMatchesExtension(path: string, body: Buffer): boolean {
  return SIGNATURES[extensionOf(path)]?.(body) ?? false;
}

/** The address of an image from its path in the content repository, for a page to link to. */
export function imageUrl(path: string): string {
  return `${CONTENT_ASSETS_URL_PREFIX}${path.slice(IMAGES_FOLDER.length)}`;
}

/**
 * The image's path in the assets bucket for the part of the address after
 * /content-assets/, or undefined if it isn't an image's path. Every part must
 * start with a letter or digit, so ".." can't get through.
 */
export function imagePathFromUrl(rest: string): string | undefined {
  const path = `${IMAGES_FOLDER}${rest}`;
  return isImagePath(path) ? path : undefined;
}
