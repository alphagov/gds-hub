import { generateKeyPairSync } from "node:crypto";
import type { Response } from "express";
import { describe, expect, it } from "vitest";
import { createJwtVerifier } from "../../../src/editing/jwt-verifier.js";
import { createSession, SESSION_MAX_SECONDS } from "../../../src/editing/sign-in/session.js";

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

function startedToken(): string {
  seconds = SIGNED_IN_AT;
  const { res, set } = fakeResponse();
  session.start(res, EDEN);
  return set[0]?.value ?? "";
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
        maxAge: SESSION_MAX_SECONDS * 1000,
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
  it("lasts the longest a session can last, then ends", () => {
    const token = startedToken();
    seconds = SIGNED_IN_AT + SESSION_MAX_SECONDS - 60;
    expect(verifier.verify(token).ok).toBe(true);
    seconds = SIGNED_IN_AT + SESSION_MAX_SECONDS + 60;
    expect(verifier.verify(token)).toEqual({ ok: false, reason: "expired" });
  });
});

describe("signing out", () => {
  it("clears the HUB_SESSION cookie", () => {
    const { res, cleared } = fakeResponse();
    session.end(res);
    expect(cleared).toEqual(["HUB_SESSION"]);
  });
});
