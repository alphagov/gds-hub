import { Router, type Response } from "express";
import { createAttemptLimiter, type AttemptLimiter } from "../lib/attempt-limiter.js";
import type { SyncTokenVerifier } from "../content-sync/sync-token.js";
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
// Failed tokens are counted per client address. A caller that fails too often
// gets 429 until the window ends, without its token being checked.

export const CONTENT_SYNC_PATH = "/internal/content-sync";

const MAX_FAILED_ATTEMPTS = 10;
const FAILURE_WINDOW_MS = 60_000;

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
  limiter: AttemptLimiter = createAttemptLimiter({
    maxFailures: MAX_FAILED_ATTEMPTS,
    windowMs: FAILURE_WINDOW_MS,
  }),
): Router {
  const router = Router();

  router.all(CONTENT_SYNC_PATH, (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  router.post(CONTENT_SYNC_PATH, async (req, res) => {
    const log = res.locals.logger.child({ component: "content-sync" });
    // req.ip follows the app's trust proxy setting, so it is the caller and not the load balancer.
    const caller = req.ip ?? "unknown";
    const wait = limiter.blockedFor(caller);
    if (wait !== undefined) {
      log.warn("content sync refused: too many failed attempts");
      res.set("Retry-After", String(wait));
      send(res, 429, { status: "rate-limited" });
      return;
    }

    const token = BEARER.exec(req.get("authorization") ?? "")?.[1];
    const verification =
      token === undefined ? ({ ok: false, reason: "malformed" } as const) : verifier.verify(token);
    if (!verification.ok) {
      limiter.recordFailure(caller);
      log.warn("content sync token refused", { reason: verification.reason });
      send(res, 401, { status: "unauthorised" });
      return;
    }

    limiter.recordSuccess(caller);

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
