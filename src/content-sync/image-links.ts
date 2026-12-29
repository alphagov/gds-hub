import { posix } from "node:path";
import { lexer, walkTokens, type Token, type Tokens } from "marked";
import { CONTENT_ASSETS_URL_PREFIX, imageUrl } from "./images.js";

// A page in the content repository links to its images by a path from the
// page's own folder, such as ../images/policies/chart.png, so the link works
// in GitHub's preview too. The sync rewrites each one to the address the app
// serves it at, and refuses a page that links to an image that isn't in the
// manifest. Links to other sites, and links that start with "/", are left alone.

export type ImageLinkResult =
  | { readonly ok: true; readonly markdown: string }
  | { readonly ok: false; readonly issues: readonly string[] };

/** A link with a scheme, such as https:. */
const HAS_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

function imagesIn(markdown: string): Tokens.Image[] {
  const found: Tokens.Image[] = [];
  // walkTokens returns the promises of async extensions. There are none here.
  void walkTokens(lexer(markdown, { gfm: true }), (token: Token) => {
    if (token.type === "image") found.push(token as Tokens.Image);
  });
  return found;
}

/**
 * Rewrites a page's image links to /content-assets/ addresses. `pagePath` is
 * the page's path in the content repository, and `imagePaths` the images in
 * the manifest. The issues name the image's place in the page and the rule
 * broken, never the link itself, so they are safe to log and store.
 */
export function rewriteImageLinks(
  markdown: string,
  pagePath: string,
  imagePaths: ReadonlySet<string>,
): ImageLinkResult {
  const issues: string[] = [];
  let rewritten = "";
  let cursor = 0;
  let relativeCount = 0;
  let servedCount = 0;

  imagesIn(markdown).forEach((image, index) => {
    const label = `image ${index + 1}`;
    const { href, raw } = image;
    if (href.startsWith(CONTENT_ASSETS_URL_PREFIX)) servedCount += 1;
    if (HAS_SCHEME.test(href) || href.startsWith("/")) return;

    if (/[?#%\\]/.test(href)) {
      issues.push(`${label}: the link must not have a query, fragment, backslash or % in it`);
      return;
    }
    const resolved = posix.join(posix.dirname(pagePath), href);
    if (!resolved.startsWith("images/") || !imagePaths.has(resolved)) {
      issues.push(`${label}: the link must be to an image in the images folder of this commit`);
      return;
    }
    // The link is written out in the image's own markup, so it can be found in it.
    const at = raw.lastIndexOf(href);
    const start = markdown.indexOf(raw, cursor);
    if (at === -1 || start === -1) {
      issues.push(`${label}: write the image as ![alt text](path), not as a reference`);
      return;
    }
    const newRaw = `${raw.slice(0, at)}${imageUrl(resolved)}${raw.slice(at + href.length)}`;
    rewritten += `${markdown.slice(cursor, start)}${newRaw}`;
    cursor = start + raw.length;
    relativeCount += 1;
  });

  if (issues.length > 0) return { ok: false, issues };
  const result = `${rewritten}${markdown.slice(cursor)}`;

  // Each image's link was found by its text, so an identical image written in a
  // code sample earlier in the page could have been changed instead. Check the
  // page now has exactly as many served images as it should.
  if (relativeCount > 0) {
    const served = imagesIn(result).filter((image) =>
      image.href.startsWith(CONTENT_ASSETS_URL_PREFIX),
    ).length;
    if (served !== servedCount + relativeCount) {
      return { ok: false, issues: ["an image link could not be rewritten"] };
    }
  }
  return { ok: true, markdown: result };
}
