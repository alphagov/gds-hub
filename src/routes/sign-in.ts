import { Router, type CookieOptions, type Request } from "express";
import { refuseCrossSiteWrites } from "../editing/cross-site.js";
import { cookieValue } from "../editing/jwt-identity.js";
import type { Session } from "../editing/sign-in/session.js";
import type { PendingSignIn, SignInProvider } from "../editing/sign-in/sign-in-provider.js";
import { HttpError } from "../lib/http-error.js";
import type { Renderer } from "../lib/render.js";
import { EDIT_PATH, SIGN_IN_PATH, SIGN_OUT_PATH } from "../site-map.js";

// Sign-in and sign-out. Every response is Cache-Control: no-store. A sign-in
// that fails for any reason gives the 401 page, which offers to try again.

export const SIGN_IN_CALLBACK_PATH = `${SIGN_IN_PATH}/callback`;

/** Holds one sign-in's state, nonce, PKCE verifier and where to go after. */
const PENDING_COOKIE = "SIGN_IN";
const PENDING_LIFETIME_MS = 10 * 60 * 1000;
const MAX_RETURN_TO_LENGTH = 2048;
const BASE = "http://hub.invalid";

interface Pending extends PendingSignIn {
  readonly returnTo: string;
}

/**
 * A path on the Hub to go back to after signing in, or /edit. Anything that
 * could leave the Hub, such as "//other.example" or "/\other.example", is
 * refused, before and after dot segments are resolved. So are the sign-in
 * pages, so a failed sign-in can't send the next one back to its callback.
 */
export function safeReturnTo(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length > MAX_RETURN_TO_LENGTH ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    return EDIT_PATH;
  }
  const url = new URL(value, BASE);
  const path = `${url.pathname}${url.search}`;
  const signInPage = url.pathname === SIGN_IN_PATH || url.pathname.startsWith(`${SIGN_IN_PATH}/`);
  return url.origin === BASE && !path.startsWith("//") && !path.includes("\\") && !signInPage
    ? path
    : EDIT_PATH;
}

function encodePending(pending: Pending): string {
  return Buffer.from(JSON.stringify(pending), "utf8").toString("base64url");
}

function decodePending(value: string | undefined): Pending | undefined {
  if (value === undefined || value.length > 4096) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const { state, nonce, codeVerifier, returnTo } = parsed as Record<string, unknown>;
    if (
      typeof state !== "string" ||
      typeof nonce !== "string" ||
      typeof codeVerifier !== "string" ||
      state === "" ||
      nonce === "" ||
      codeVerifier === ""
    ) {
      return undefined;
    }
    return { state, nonce, codeVerifier, returnTo: safeReturnTo(returnTo) };
  } catch {
    return undefined;
  }
}

function queryOf(req: Request): URLSearchParams {
  return new URL(req.originalUrl, BASE).searchParams;
}

export interface SignInRouterOptions {
  /** Send cookies over HTTPS only. */
  readonly secure: boolean;
}

export function signInRouter(
  renderer: Renderer,
  provider: SignInProvider,
  session: Session,
  { secure }: SignInRouterOptions,
): Router {
  const router = Router();
  const pendingCookie: CookieOptions = {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: SIGN_IN_PATH,
  };

  router.use([SIGN_IN_PATH, SIGN_OUT_PATH], (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  router.get(SIGN_IN_PATH, async (req, res) => {
    const { url, pending } = await provider.start();
    const returnTo = safeReturnTo(queryOf(req).get("returnTo"));
    res.cookie(PENDING_COOKIE, encodePending({ ...pending, returnTo }), {
      ...pendingCookie,
      maxAge: PENDING_LIFETIME_MS,
    });
    res.redirect(303, url.toString());
  });

  router.get(SIGN_IN_CALLBACK_PATH, async (req, res) => {
    const pending = decodePending(cookieValue(req.headers.cookie, PENDING_COOKIE));
    // One callback per sign-in: the pending values can't be used again.
    res.clearCookie(PENDING_COOKIE, pendingCookie);
    if (pending === undefined) {
      res.locals.logger.warn("sign-in refused", { reason: "no_pending_sign_in" });
      throw new HttpError(401);
    }
    const { state, nonce, codeVerifier, returnTo } = pending;
    const result = await provider.finish(queryOf(req), { state, nonce, codeVerifier });
    if (!result.ok) {
      res.locals.logger.warn("sign-in refused", { reason: result.reason });
      throw new HttpError(401);
    }
    session.start(res, result.person);
    // Never the email: the audit log records who changes what.
    res.locals.logger.info("signed in");
    res.redirect(303, returnTo);
  });

  router.post(SIGN_OUT_PATH, refuseCrossSiteWrites(), (_req, res) => {
    session.end(res);
    res.locals.logger.info("signed out");
    // Not the home page: that needs sign-in, so Google would sign them straight back in.
    res.redirect(303, SIGN_OUT_PATH);
  });

  router.get(SIGN_OUT_PATH, async (_req, res) => {
    await renderer.render(res, "pages/signed-out.njk", {
      title: "You have signed out",
      signInHref: SIGN_IN_PATH,
    });
  });

  return router;
}
