import { Router, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import type { SyncTokenVerifier } from "../content-sync/sync-token.js";
import type { Logger } from "../lib/logger.js";
import type { ContentSyncService } from "../services/content-sync/content-sync-service.js";

// The endpoint the content sync Lambda calls once the content repository's
// workflow has uploaded a manifest. Only the Lambda can reach it: the regional
// WAF lets this one path through with the Lambda's header, and CloudFront
// blocks /internal/*. The token is what the app trusts, never the network.
//
// The token is read from the Authorization header and never logged. The body
// is never read: the token names the manifest. Every token the verifier
// refuses gets the same 401, so a caller can't learn which check failed.
//
// Requests are counted per client address, in memory on each instance. The
// Lambda calls once per manifest, so a caller over the limit gets 429 until
// the window ends, without its token being checked.

export const CONTENT_SYNC_PATH = "/internal/content-sync";

export interface ContentSyncRateLimit {
  /** The most requests one client address may make in each window. */
  readonly limit: number;
  readonly windowMs: number;
}

const DEFAULT_RATE_LIMIT: ContentSyncRateLimit = { limit: 30, windowMs: 60_000 };

const BEARER = /^Bearer ([A-Za-z0-9._-]+)$/;

export interface ContentSyncResponse {
  readonly status:
    "accepted" | "refused" | "replayed" | "unauthorised" | "unavailable" | "rate-limited";
  /** The run recorded for the manifest, if there is one. */
  readonly runId?: number;
  /** Why the manifest was refused. Safe to return: it says nothing about the content. */
  readonly reason?: string;
}

function send(res: Response, statusCode: number, body: ContentSyncResponse): void {
  res.status(statusCode).json(body);
}

export function contentSyncRouter(
  verifier: SyncTokenVerifier,
  service: Pick<ContentSyncService, "accept">,
  logger: Logger,
  { limit, windowMs }: ContentSyncRateLimit = DEFAULT_RATE_LIMIT,
): Router {
  const router = Router();
  const limitLog = logger.child({ component: "content-sync" });

  router.all(CONTENT_SYNC_PATH, (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  // Keyed by req.ip, which follows the app's trust proxy setting, so it is the
  // caller and not the load balancer. Over the limit, it sets Retry-After.
  const limiter = rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    // The library's own warnings, such as a trust proxy setting it thinks is unsafe.
    logger: {
      warn: (warning: unknown) => {
        limitLog.warn("content sync rate limit warning", { detail: String(warning) });
      },
      error: (error: unknown, message?: string) => {
        limitLog.error(message ?? "content sync rate limit error", { detail: String(error) });
      },
    },
    handler: (_req, res) => {
      res.locals.logger
        .child({ component: "content-sync" })
        .warn("content sync refused: too many requests");
      send(res, 429, { status: "rate-limited" });
    },
  });

  router.post(CONTENT_SYNC_PATH, limiter, async (req, res) => {
    const log = res.locals.logger.child({ component: "content-sync" });
    const token = BEARER.exec(req.get("authorization") ?? "")?.[1];
    const verification =
      token === undefined ? ({ ok: false, reason: "malformed" } as const) : verifier.verify(token);
    if (!verification.ok) {
      log.warn("content sync token refused", { reason: verification.reason });
      send(res, 401, { status: "unauthorised" });
      return;
    }

    let result;
    try {
      result = await service.accept(verification.claims);
    } catch (error) {
      // Nothing was recorded, so the token isn't used up and the Lambda can try again.
      log.error("content sync could not accept the manifest", {
        errorName: error instanceof Error ? error.name : "unknown",
      });
      res.set("Retry-After", "30");
      send(res, 503, { status: "unavailable" });
      return;
    }
    switch (result.outcome) {
      case "accepted":
        send(res, 202, { status: "accepted", runId: result.runId });
        return;
      case "replayed":
        // Already accepted once. The Lambda treats this as done, not as a failure to retry.
        send(res, 409, { status: "replayed" });
        return;
      case "refused":
        send(res, 422, {
          status: "refused",
          reason: result.reason,
          ...(result.runId === undefined ? {} : { runId: result.runId }),
        });
        return;
      case "unavailable":
        res.set("Retry-After", "30");
        send(res, 503, { status: "unavailable" });
        return;
    }
  });

  return router;
}
