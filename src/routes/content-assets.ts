import { Router } from "express";
import { CONTENT_ASSETS_URL_PREFIX } from "../content-sync/images.js";
import type { ContentAssetService } from "../services/content-sync/content-asset-service.js";

// Serves the images the content sync copied to the private assets bucket. The
// bucket can't be reached any other way, so an image is shown only to someone
// the app lets read a page: this router is mounted after the sign-in check.
//
// The response says the image can't be sniffed, framed or run, and may be kept
// only by the browser, never by a cache that could give it to someone else.

/** How long a browser may keep an image. */
const BROWSER_CACHE_SECONDS = 300;

export function contentAssetsRouter(assets: ContentAssetService): Router {
  const router = Router();

  router.get(`${CONTENT_ASSETS_URL_PREFIX}*rest`, async (req, res, next) => {
    try {
      const parts = (req.params as { rest?: string[] }).rest ?? [];
      const asset = await assets.find(parts.join("/"));
      if (asset === undefined) {
        next();
        return;
      }
      res.set({
        "Content-Type": asset.contentType,
        "Content-Length": String(asset.body.length),
        "Cache-Control": `private, max-age=${BROWSER_CACHE_SECONDS}`,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox; frame-ancestors 'none'",
        "Cross-Origin-Resource-Policy": "same-origin",
      });
      res.send(asset.body);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
