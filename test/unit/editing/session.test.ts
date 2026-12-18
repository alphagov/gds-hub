import { generateKeyPairSync } from "node:crypto";
import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { createJwtVerifier } from "../../../src/editing/jwt-verifier.js";
import {
  createSession,
  SESSION_IDLE_SECONDS,
  SESSION_MAX_SECONDS,
} from "../../../src/editing/sign-in/session.js";
import { signToken } from "../../../src/editing/jwt-signer.js";

// The key pair is made when the tests run and thrown away after.

const ISSUER = "hub-test";
const AUDIENCE = "hub.test";
const SIGNED_IN_AT = 1_900_000_000;
const EDEN = { email: "eden.editor@example.com", name: "Eden Editor" };

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKey = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const publicKey = pair.publicKey.export({ type: "spki", format: "pem" }).toString();

let seconds = SIGNED_IN_AT;
const now = () => seconds * 1000;
const verifier = createJwtVerifier({ publicKey, issuer: ISSUER, audience: AUDIENCE, now });
const session = createSession({
  privateKey,
  issuer: ISSUER,
  audience: AUDIENCE,
  verifier,
  secure: true,
  now,
});

interface SetCookie {
  readonly name: string;
  readonly value: string;
  readonly options: Record<string, unknown>;
}

function fakeResponse() {
  const set: SetCookie[] = [];
  const cleared: string[] = [];
  const res = {
    cookie: (name: string, value: string, options: Record<string, unknown>) => {
      set.push({ name, value, options });
    },
    clearCookie: (name: string) => {
      cleared.push(name);
    },
  } as unknown as Response;
  return { res, set, cleared };
}

function requestWith(token: string | undefined): Request {
  const headers = token === undefined ? {} : { cookie: `HUB_SESSION=${token}` };
  return { headers } as unknown as Request;
}

function startedToken(): string {
  seconds = SIGNED_IN_AT;
  const { res, set } = fakeResponse();
  session.start(res, EDEN);
  return set[0]?.value ?? "";
}

/** The token renew() sets for `token` at `at` seconds, if it sets one. */
function renewedAt(token: string, at: number): SetCookie | undefined {
  seconds = at;
  const { res, set } = fakeResponse();
  const next = vi.fn();
  session.renew()(requestWith(token), res, next);
  expect(next).toHaveBeenCalledWith();
  return set[0];
}

describe("signing in", () => {
  it("sets a HUB_SESSION cookie that only the server can read, over HTTPS", () => {
    seconds = SIGNED_IN_AT;
    const { res, set } = fakeResponse();
    session.start(res, EDEN);

    expect(set).toHaveLength(1);
    expect(set[0]).toMatchObject({
      name: "HUB_SESSION",
      options: {
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: "/",
        maxAge: SESSION_IDLE_SECONDS * 1000,
      },
    });
  });

  it("gives a token the app accepts, with the person and when they signed in", () => {
    expect(verifier.verify(startedToken())).toEqual({
      ok: true,
      claims: { ...EDEN, authTime: SIGNED_IN_AT },
    });
  });
});

describe("a session", () => {
  it("ends after a time with no requests", () => {
    const token = startedToken();
    seconds = SIGNED_IN_AT + SESSION_IDLE_SECONDS + 60;
    expect(verifier.verify(token)).toEqual({ ok: false, reason: "expired" });
  });

  it("is extended by each request", () => {
    const token = startedToken();
    const renewed = renewedAt(token, SIGNED_IN_AT + 60 * 60);

    seconds = SIGNED_IN_AT + SESSION_IDLE_SECONDS + 60;
    expect(verifier.verify(token).ok).toBe(false);
    expect(verifier.verify(renewed?.value ?? "")).toEqual({
      ok: true,
      claims: { ...EDEN, authTime: SIGNED_IN_AT },
    });
  });

  it("is never extended past the longest a session can last", () => {
    let token = startedToken();
    for (let at = SIGNED_IN_AT + 3600; at < SIGNED_IN_AT + SESSION_MAX_SECONDS; at += 3600) {
      token = renewedAt(token, at)?.value ?? "";
    }
    const last = renewedAt(token, SIGNED_IN_AT + SESSION_MAX_SECONDS - 600);

    expect(last?.options.maxAge).toBe(600 * 1000);
    seconds = SIGNED_IN_AT + SESSION_MAX_SECONDS + 60;
    expect(verifier.verify(last?.value ?? "").ok).toBe(false);
  });

  it("isn't extended once the longest a session can last has passed", () => {
    const token = signToken(
      {
        email: EDEN.email,
        iss: ISSUER,
        aud: AUDIENCE,
        auth_time: SIGNED_IN_AT,
        exp: SIGNED_IN_AT + SESSION_MAX_SECONDS + 3600,
      },
      privateKey,
    );
    expect(renewedAt(token, SIGNED_IN_AT + SESSION_MAX_SECONDS)).toBeUndefined();
  });

  it("isn't extended once it has ended", () => {
    const token = startedToken();
    expect(renewedAt(token, SIGNED_IN_AT + SESSION_IDLE_SECONDS + 60)).toBeUndefined();
  });

  it("isn't made from a token the app doesn't accept", () => {
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    const forged = signToken(
      {
        email: EDEN.email,
        iss: ISSUER,
        aud: AUDIENCE,
        auth_time: SIGNED_IN_AT,
        exp: SIGNED_IN_AT + 3600,
      },
      other,
    );
    expect(renewedAt(forged, SIGNED_IN_AT + 60)).toBeUndefined();
  });

  it("isn't extended for a token the app didn't make at sign-in", () => {
    const token = signToken(
      { email: EDEN.email, iss: ISSUER, aud: AUDIENCE, exp: SIGNED_IN_AT + 3600 },
      privateKey,
    );
    expect(renewedAt(token, SIGNED_IN_AT + 60)).toBeUndefined();
  });

  it("does nothing without a cookie", () => {
    expect(renewedAt(undefined as unknown as string, SIGNED_IN_AT)).toBeUndefined();
  });
});

describe("signing out", () => {
  it("clears the HUB_SESSION cookie", () => {
    const { res, cleared } = fakeResponse();
    session.end(res);
    expect(cleared).toEqual(["HUB_SESSION"]);
  });
});
