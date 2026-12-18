import type { CookieOptions, RequestHandler, Response } from "express";
import { cookieValue, SESSION_COOKIE } from "../jwt-identity.js";
import { signToken } from "../jwt-signer.js";
import type { JwtVerifier } from "../jwt-verifier.js";
import type { SignedInPerson } from "./sign-in-provider.js";

// The signed-in session: the HUB_SESSION cookie, signed by the app. jwt-identity.ts
// checks it on every /edit and /admin request, and the role still comes from
// `users` each time.

/** A session ends after this long with no /edit or /admin request. */
export const SESSION_IDLE_SECONDS = 2 * 60 * 60;
/** And always this long after signing in, however busy. */
export const SESSION_MAX_SECONDS = 8 * 60 * 60;

export interface SessionOptions {
  /** As PEM. */
  readonly privateKey: string;
  readonly issuer: string;
  readonly audience: string;
  /** Checks the cookie before it is renewed. */
  readonly verifier: JwtVerifier;
  /** Send the cookie over HTTPS only. True everywhere except a developer's machine and the tests. */
  readonly secure: boolean;
  /** The time now, in milliseconds. For tests. */
  readonly now?: () => number;
}

export interface Session {
  /** Signs the person in, from now. */
  start(res: Response, person: SignedInPerson): void;
  /** Extends a valid session on each request, up to SESSION_MAX_SECONDS after sign-in. */
  renew(): RequestHandler;
  /** Signs the person out. */
  end(res: Response): void;
}

export function createSession(options: SessionOptions): Session {
  const now = (): number => Math.floor((options.now ?? Date.now)() / 1000);
  const cookie: CookieOptions = {
    httpOnly: true,
    secure: options.secure,
    sameSite: "lax",
    path: "/",
  };

  function issue(res: Response, person: SignedInPerson, authTime: number): void {
    const iat = now();
    const exp = Math.min(iat + SESSION_IDLE_SECONDS, authTime + SESSION_MAX_SECONDS);
    if (exp <= iat) return;
    const token = signToken(
      {
        email: person.email,
        ...(person.name === undefined ? {} : { name: person.name }),
        iss: options.issuer,
        aud: options.audience,
        iat,
        auth_time: authTime,
        exp,
      },
      options.privateKey,
    );
    res.cookie(SESSION_COOKIE, token, { ...cookie, maxAge: (exp - iat) * 1000 });
  }

  return {
    start(res, person) {
      issue(res, person, now());
    },

    renew() {
      return (req, res, next) => {
        const token = cookieValue(req.headers.cookie, SESSION_COOKIE);
        const result = token === undefined ? undefined : options.verifier.verify(token);
        // Only sessions the app started have auth_time. A token without one
        // (such as from npm run dev:token) keeps the expiry it was made with.
        if (result?.ok === true && result.claims.authTime !== undefined) {
          const { email, name, authTime } = result.claims;
          issue(res, name === undefined ? { email } : { email, name }, authTime);
        }
        next();
      };
    },

    end(res) {
      res.clearCookie(SESSION_COOKIE, cookie);
    },
  };
}
