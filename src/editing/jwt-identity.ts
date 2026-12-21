import type { UserRecord, UserRepository } from "../repositories/index.js";
import { ActorError, createActor, normaliseName, type Actor } from "../services/audit/actor.js";
import {
  hasRole,
  type EditorIdentity,
  type EditorIdentityProvider,
  type IdentifiableRequest,
} from "./editor-identity.js";
import type { JwtVerifier } from "./jwt-verifier.js";

/**
 * The cookie the app sets when someone signs in (src/editing/sign-in/session.ts).
 * Not "TOKEN": that is the old Hub's Lambda@Edge cookie, and the two must never clash.
 */
export const SESSION_COOKIE = "HUB_SESSION";

/** Editors and admins sign in again this long after signing in. Everyone else lasts the whole session. */
export const EDITOR_SIGN_IN_SECONDS = 3 * 60 * 60;

/**
 * The value of one cookie from the Cookie header, or undefined. If the cookie
 * appears more than once the request is ambiguous, so it is treated as missing.
 */
export function cookieValue(header: string | undefined, name: string): string | undefined {
  if (header === undefined) return undefined;
  const values = header
    .split(";")
    .map((pair) => pair.trim())
    .filter((pair) => pair.startsWith(`${name}=`))
    .map((pair) => pair.slice(name.length + 1));
  const [value] = values;
  return values.length === 1 && value !== "" ? value : undefined;
}

export interface JwtIdentityOptions {
  readonly verifier: JwtVerifier;
  /** Finds people by email, and keeps their name up to date. */
  readonly users: Pick<UserRepository, "getByEmail" | "update">;
  /** The time now, in milliseconds. For tests. */
  readonly now?: () => number;
}

/**
 * Identifies editors from the signed HUB_SESSION cookie. A request with no token, or
 * a token that fails any check, is not identified (so requireRole gives a
 * 401). Otherwise the role comes from `users`, and someone with no row is a
 * viewer. An editor or admin who signed in more than EDITOR_SIGN_IN_SECONDS
 * ago is not identified, so they sign in again. The name in the token is kept
 * on their row, with an audit entry.
 */
export function createJwtIdentity({
  verifier,
  users,
  now = Date.now,
}: JwtIdentityOptions): EditorIdentityProvider {
  async function keepNameCurrent(user: UserRecord, actor: Actor): Promise<void> {
    if (actor.name === undefined || actor.name === user.displayName) return;
    await users.update(user.id, { displayName: actor.name }, actor, {
      changeSummary: "Name updated from sign-in",
    });
  }

  return {
    async identify(
      req: IdentifiableRequest,
      requestId?: string,
    ): Promise<EditorIdentity | undefined> {
      const token = cookieValue(req.headers.cookie, SESSION_COOKIE);
      if (token === undefined) return undefined;

      const result = verifier.verify(token);
      if (!result.ok) return undefined;

      let actor: Actor;
      try {
        actor = createActor({ email: result.claims.email, name: result.claims.name, requestId });
      } catch (error) {
        if (error instanceof ActorError) return undefined;
        throw error;
      }

      const user = await users.getByEmail(actor.email);
      if (user === undefined) return { actor, verified: true, role: "viewer" };

      // A token with no sign-in time can't show it is recent enough.
      const { authTime } = result.claims;
      if (
        hasRole(user.role, "editor") &&
        (authTime === undefined || now() / 1000 - authTime > EDITOR_SIGN_IN_SECONDS)
      ) {
        return undefined;
      }

      await keepNameCurrent(user, actor);
      const stored = actor.name === undefined ? storedName(user) : undefined;
      return {
        actor: stored === undefined ? actor : { ...actor, name: stored },
        verified: true,
        role: user.role,
      };
    },
  };
}

/** The name an admin typed for someone, if it can go in the audit log as it is. */
function storedName(user: UserRecord): string | undefined {
  if (user.displayName === null) return undefined;
  try {
    return normaliseName(user.displayName);
  } catch {
    return undefined;
  }
}
