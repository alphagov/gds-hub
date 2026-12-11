import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import { HttpError } from "../lib/http-error.js";

/** The header CloudFront adds to every request it sends to the load balancer. */
export const ORIGIN_VERIFY_HEADER = "x-origin-verify";

/**
 * The load balancer's own health checks go straight to the container, without
 * the header, so this path is always allowed. It shows nothing but the version.
 */
const UNCHECKED_PATHS: ReadonlySet<string> = new Set(["/health"]);

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Refuses, with a 403, any request that doesn't carry CloudFront's secret
 * X-Origin-Verify header, so the app can't be used by going straight to the
 * load balancer, even if its web ACL is ever detached. The values are compared
 * as hashes in constant time, and the header is never logged.
 */
export function requireOriginVerify(secret: string): RequestHandler {
  const expected = digest(secret);
  return (req, _res, next) => {
    if (UNCHECKED_PATHS.has(req.path)) {
      next();
      return;
    }
    const sent = req.headers[ORIGIN_VERIFY_HEADER];
    const matches = typeof sent === "string" && timingSafeEqual(digest(sent), expected);
    next(matches ? undefined : new HttpError(403, "the request did not come through CloudFront"));
  };
}
