import type { CookieOptions, Response } from "express";
import { SESSION_COOKIE } from "../jwt-identity.js";
import { signToken } from "../jwt-signer.js";
import type { SignedInPerson } from "./sign-in-provider.js";

// The signed-in session: the HUB_SESSION cookie, signed by the app. jwt-identity.ts
// checks it on every request, and the role still comes from `users` each time.

/** A session ends this long after signing in. Editors and admins sign in again sooner (jwt-identity.ts). */
export const SESSION_MAX_SECONDS = 8 * 60 * 60;

export interface SessionOptions {
  /** As PEM. */
  readonly privateKey: string;
  readonly issuer: string;
  readonly audience: string;
  /** Send the cookie over HTTPS only. True everywhere except a developer's machine and the tests. */
  readonly secure: boolean;
  /** The time now, in milliseconds. For tests. */
  readonly now?: () => number;
}

export interface Session {
  /** Signs the person in, from now. */
  start(res: Response, person: SignedInPerson): void;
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

  return {
    start(res, person) {
      const iat = now();
      const token = signToken(
        {
          email: person.email,
          ...(person.name === undefined ? {} : { name: person.name }),
          iss: options.issuer,
          aud: options.audience,
          iat,
          auth_time: iat,
          exp: iat + SESSION_MAX_SECONDS,
        },
        options.privateKey,
      );
      res.cookie(SESSION_COOKIE, token, { ...cookie, maxAge: SESSION_MAX_SECONDS * 1000 });
    },

    end(res) {
      res.clearCookie(SESSION_COOKIE, cookie);
    },
  };
}
