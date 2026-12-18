import type { Request, RequestHandler } from "express";
import { HttpError, NoPermissionError } from "../lib/http-error.js";
import { USER_ROLES, type UserRole } from "../repositories/index.js";
import type { Actor } from "../services/audit/actor.js";

/** Who is making an edit, and whether that has been checked. */
export interface EditorIdentity {
  /** Recorded in the audit log against every change. */
  readonly actor: Actor;
  /** True only when the provider has checked who the editor is (for example a verified JWT). */
  readonly verified: boolean;
  /** What they may do. Someone with no row in `users` is a viewer. */
  readonly role: UserRole;
}

/**
 * True only if `role` is a known role at or above `minimum`. Anything else,
 * including a role this code doesn't know, is false.
 */
export function hasRole(role: unknown, minimum: UserRole): boolean {
  const rank = USER_ROLES.indexOf(role as UserRole);
  return rank !== -1 && rank >= USER_ROLES.indexOf(minimum);
}

/** The part of a request a provider may read to tell who is editing. */
export type IdentifiableRequest = Pick<Request, "headers">;

/**
 * Decides who is editing. This is the one place editing asks "who is this?":
 * test mode answers with a fixed, unverified actor, and a provider that
 * verifies the signed-in HUB_SESSION cookie (or a later identity provider) can replace it
 * without any change to the routes.
 */
export interface EditorIdentityProvider {
  /**
   * The editor making the request, or undefined to refuse it. A provider
   * that can't tell (for example, its key server is unreachable) should
   * reject, never return an identity. `requestId` is for any audited write
   * the provider makes, such as keeping the person's name current.
   */
  identify(req: IdentifiableRequest, requestId?: string): Promise<EditorIdentity | undefined>;
}

/**
 * Asks the provider on every request and lets it go ahead only for someone
 * whose role is at least `minimum`, putting them on `res.locals.editor` with
 * the request's ID added to their actor. It denies by default:
 *
 * - a request the provider doesn't identify (no token, or one that fails its
 *   checks) is refused with a 401, because we don't know who it is
 * - someone identified whose role is lower, or not one this code knows, is
 *   refused with a 403 that tells them to ask a Hub admin
 * - a provider that fails passes the failure on, so the request never goes
 *   ahead unidentified
 */
export function requireRole(provider: EditorIdentityProvider, minimum: UserRole): RequestHandler {
  return (req, res, next) => {
    provider.identify(req, res.locals.requestId).then(
      (identity) => {
        if (identity === undefined) {
          next(new HttpError(401));
          return;
        }
        if (!hasRole(identity.role, minimum)) {
          next(new NoPermissionError());
          return;
        }
        res.locals.editor = {
          verified: identity.verified,
          role: identity.role,
          actor: { ...identity.actor, requestId: res.locals.requestId },
        };
        next();
      },
      (error: unknown) => {
        next(error);
      },
    );
  };
}
