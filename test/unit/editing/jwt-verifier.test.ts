import { createHmac, createPublicKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { signToken, type TokenClaims } from "../../../src/editing/jwt-signer.js";
import {
  createJwtVerifier,
  JwtKeyError,
  parseRsaPublicKey,
  type JwtVerifier,
} from "../../../src/editing/jwt-verifier.js";

// Every key here is made when the tests run and thrown away after.

const ISSUER = "test-issuer";
const AUDIENCE = "hub.test";
const NOW_SECONDS = 1_900_000_000;

let privateKey: KeyObject;
let publicPem: string;
let otherPrivateKey: KeyObject;
let verifier: JwtVerifier;

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/** The claims with one left out. */
function without(claims: TokenClaims, name: string): TokenClaims {
  return Object.fromEntries(Object.entries(claims).filter(([key]) => key !== name));
}

function goodClaims(overrides: TokenClaims = {}): TokenClaims {
  return {
    email: "editor@example.com",
    name: "Eden Editor",
    iss: ISSUER,
    aud: AUDIENCE,
    iat: NOW_SECONDS - 60,
    exp: NOW_SECONDS + 3600,
    ...overrides,
  };
}

beforeAll(() => {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  privateKey = pair.privateKey;
  publicPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
  otherPrivateKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  verifier = createJwtVerifier({
    publicKey: publicPem,
    issuer: ISSUER,
    audience: AUDIENCE,
    now: () => NOW_SECONDS * 1000,
  });
});

describe("a token that passes every check", () => {
  it("gives the email and name", () => {
    expect(verifier.verify(signToken(goodClaims(), privateKey))).toEqual({
      ok: true,
      claims: { email: "editor@example.com", name: "Eden Editor" },
    });
  });

  it("gives only the email when the token has no name", () => {
    const claims = without(goodClaims(), "name");
    expect(verifier.verify(signToken(claims, privateKey))).toEqual({
      ok: true,
      claims: { email: "editor@example.com" },
    });
  });

  it("gives when the person signed in, when it says", () => {
    const token = signToken(goodClaims({ auth_time: NOW_SECONDS - 600 }), privateKey);
    expect(verifier.verify(token)).toEqual({
      ok: true,
      claims: { email: "editor@example.com", name: "Eden Editor", authTime: NOW_SECONDS - 600 },
    });
  });

  it("is accepted when the audience is one of several", () => {
    const token = signToken(goodClaims({ aud: ["other.test", AUDIENCE] }), privateKey);
    expect(verifier.verify(token).ok).toBe(true);
  });

  it("is accepted just inside the clock tolerance after it expires", () => {
    const token = signToken(goodClaims({ exp: NOW_SECONDS - 29 }), privateKey);
    expect(verifier.verify(token).ok).toBe(true);
  });
});

describe("a token that is refused", () => {
  it("has expired", () => {
    const token = signToken(goodClaims({ exp: NOW_SECONDS - 31 }), privateKey);
    expect(verifier.verify(token)).toEqual({ ok: false, reason: "expired" });
  });

  it("has no expiry", () => {
    const claims = without(goodClaims(), "exp");
    expect(verifier.verify(signToken(claims, privateKey))).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("is not valid yet", () => {
    const token = signToken(goodClaims({ nbf: NOW_SECONDS + 120 }), privateKey);
    expect(verifier.verify(token)).toEqual({ ok: false, reason: "not_yet_valid" });
  });

  it("says it was issued in the future", () => {
    const token = signToken(goodClaims({ iat: NOW_SECONDS + 120 }), privateKey);
    expect(verifier.verify(token)).toEqual({ ok: false, reason: "not_yet_valid" });
  });

  it("has a changed payload", () => {
    const [header, , signature] = signToken(goodClaims(), privateKey).split(".");
    const forged = encode(goodClaims({ email: "admin@example.com" }));
    expect(verifier.verify(`${header}.${forged}.${signature}`)).toEqual({
      ok: false,
      reason: "signature",
    });
  });

  it("has a changed signature", () => {
    const [header, payload, signature = ""] = signToken(goodClaims(), privateKey).split(".");
    // A character in the middle: the last one can hold only padding bits.
    const changed = signature[10] === "A" ? "B" : "A";
    const tampered = `${signature.slice(0, 10)}${changed}${signature.slice(11)}`;
    expect(verifier.verify(`${header}.${payload}.${tampered}`)).toEqual({
      ok: false,
      reason: "signature",
    });
  });

  it("was signed by a different key", () => {
    expect(verifier.verify(signToken(goodClaims(), otherPrivateKey))).toEqual({
      ok: false,
      reason: "signature",
    });
  });

  it("asks for no algorithm", () => {
    const token = `${encode({ alg: "none", typ: "JWT" })}.${encode(goodClaims())}.`;
    expect(verifier.verify(token).ok).toBe(false);
    const withSignature = `${encode({ alg: "none" })}.${encode(goodClaims())}.c2ln`;
    expect(verifier.verify(withSignature)).toEqual({ ok: false, reason: "algorithm" });
  });

  it("is signed with HS256 using the public key as the secret", () => {
    const signed = `${encode({ alg: "HS256", typ: "JWT" })}.${encode(goodClaims())}`;
    const signature = createHmac("sha256", publicPem).update(signed).digest("base64url");
    expect(verifier.verify(`${signed}.${signature}`)).toEqual({ ok: false, reason: "algorithm" });
  });

  it("has a critical header the verifier doesn't know", () => {
    const signed = `${encode({ alg: "RS256", crit: ["exp"] })}.${encode(goodClaims())}`;
    expect(verifier.verify(`${signed}.c2ln`)).toEqual({ ok: false, reason: "algorithm" });
  });

  it("has the wrong issuer", () => {
    const token = signToken(goodClaims({ iss: "someone-else" }), privateKey);
    expect(verifier.verify(token)).toEqual({ ok: false, reason: "issuer" });
  });

  it("has the wrong audience", () => {
    const token = signToken(goodClaims({ aud: "other.test" }), privateKey);
    expect(verifier.verify(token)).toEqual({ ok: false, reason: "audience" });
  });

  it("says when the person signed in with something that isn't a time", () => {
    const token = signToken(goodClaims({ auth_time: "yesterday" }), privateKey);
    expect(verifier.verify(token)).toEqual({ ok: false, reason: "malformed" });
  });

  it("has no email", () => {
    const claims = without(goodClaims(), "email");
    expect(verifier.verify(signToken(claims, privateKey))).toEqual({
      ok: false,
      reason: "email",
    });
  });

  it.each([
    ["an empty string", ""],
    ["two parts", "abc.def"],
    ["four parts", "a.b.c.d"],
    ["characters outside base64url", "a+b.c/d.e=f"],
    ["a header that is not JSON", `${Buffer.from("nope").toString("base64url")}.e30.c2ln`],
    ["a very long value", "a".repeat(9000)],
  ])("is badly formed: %s", (_case, token) => {
    expect(verifier.verify(token)).toEqual({ ok: false, reason: "malformed" });
  });
});

describe("the public key", () => {
  it("accepts line breaks written as \\n", () => {
    expect(() => parseRsaPublicKey(publicPem.replaceAll("\n", "\\n"))).not.toThrow();
  });

  it("refuses a private key", () => {
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    expect(() => parseRsaPublicKey(pem)).toThrow(JwtKeyError);
  });

  it("refuses a key that is not RSA", () => {
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
    expect(() => parseRsaPublicKey(pem)).toThrow(JwtKeyError);
  });

  it("refuses an RSA key shorter than 2048 bits", () => {
    // A made-up 1024-bit modulus: only a public key, so no weak key pair is made.
    const publicKey = createPublicKey({
      key: { kty: "RSA", n: Buffer.alloc(128, 0xff).toString("base64url"), e: "AQAB" },
      format: "jwk",
    });
    const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
    expect(() => parseRsaPublicKey(pem)).toThrow("must be an RSA public key of at least 2048 bits");
  });

  it("refuses text that is not a key", () => {
    expect(() => parseRsaPublicKey("not a key")).toThrow(JwtKeyError);
  });
});
