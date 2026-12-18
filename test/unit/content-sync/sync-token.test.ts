import { createHmac, generateKeyPairSync, sign } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import {
  createSyncTokenVerifier,
  parseManifestKey,
  parseP256PublicKey,
  SyncTokenKeyError,
  type SyncTokenVerifier,
} from "../../../src/content-sync/sync-token.js";
import {
  commitSha,
  manifestKey,
  signSyncToken,
  SYNC_AUDIENCE,
  SYNC_ISSUER,
  SYNC_KEY_ID,
  syncKeys,
  type SyncKeys,
} from "./fixtures.js";

const NOW_SECONDS = 1_900_000_000;
const MANIFEST_SHA256 = "a".repeat(64);

let keys: SyncKeys;
let otherKeys: SyncKeys;
let verifier: SyncTokenVerifier;

function goodClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: SYNC_ISSUER,
    aud: SYNC_AUDIENCE,
    iat: NOW_SECONDS - 10,
    exp: NOW_SECONDS + 290,
    jti: "0b6f3e0c-5d0a-4c1e-9f1b-2a7c9e4d8b11",
    manifest_key: manifestKey("development", "c".repeat(40)),
    manifest_sha256: MANIFEST_SHA256,
    ...overrides,
  };
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

beforeAll(() => {
  keys = syncKeys();
  otherKeys = syncKeys();
  verifier = createSyncTokenVerifier({
    publicKey: keys.publicPem,
    keyId: SYNC_KEY_ID,
    issuer: SYNC_ISSUER,
    audience: SYNC_AUDIENCE,
    now: () => NOW_SECONDS * 1000,
  });
});

describe("a sync token that passes every check", () => {
  it("gives the token ID, its expiry and the manifest it names", () => {
    const result = verifier.verify(signSyncToken(keys.privateKey, goodClaims()));
    expect(result).toEqual({
      ok: true,
      claims: {
        jti: "0b6f3e0c-5d0a-4c1e-9f1b-2a7c9e4d8b11",
        expiresAt: new Date((NOW_SECONDS + 290 + 30) * 1000),
        manifestKey: manifestKey("development", "c".repeat(40)),
        manifestSha256: MANIFEST_SHA256,
      },
    });
  });
});

describe("a sync token that is refused", () => {
  it("is refused when it isn't three base64url parts", () => {
    expect(verifier.verify("not-a-token")).toEqual({ ok: false, reason: "malformed" });
    expect(verifier.verify("a.b.c.d")).toEqual({ ok: false, reason: "malformed" });
  });

  it("is refused when it is far longer than any real token", () => {
    const token = signSyncToken(keys.privateKey, goodClaims({ padding: "x".repeat(5000) }));
    expect(verifier.verify(token)).toEqual({ ok: false, reason: "malformed" });
  });

  it("is refused when it asks for another algorithm, or none", () => {
    for (const alg of ["none", "HS256", "RS256", "ES384"]) {
      const token = signSyncToken(keys.privateKey, goodClaims(), { alg, kid: SYNC_KEY_ID });
      expect(verifier.verify(token)).toEqual({ ok: false, reason: "algorithm" });
    }
  });

  it("is refused when it is signed with HMAC using the public key as the secret", () => {
    const signed = `${encode({ alg: "HS256", kid: SYNC_KEY_ID })}.${encode(goodClaims())}`;
    const signature = createHmac("sha256", keys.publicPem).update(signed).digest("base64url");
    expect(verifier.verify(`${signed}.${signature}`)).toEqual({ ok: false, reason: "algorithm" });
  });

  it("is refused when its header carries a key or critical rules", () => {
    for (const extra of [{ jwk: {} }, { jku: "https://example.com" }, { x5c: [] }, { crit: [] }]) {
      const header = { alg: "ES256", kid: SYNC_KEY_ID, ...extra };
      const token = signSyncToken(keys.privateKey, goodClaims(), header);
      expect(verifier.verify(token)).toEqual({ ok: false, reason: "algorithm" });
    }
  });

  it("is refused when it names another key", () => {
    const token = signSyncToken(keys.privateKey, goodClaims(), { alg: "ES256", kid: "other" });
    expect(verifier.verify(token)).toEqual({ ok: false, reason: "key_id" });
  });

  it("is refused when it is signed with another key", () => {
    const token = signSyncToken(otherKeys.privateKey, goodClaims());
    expect(verifier.verify(token)).toEqual({ ok: false, reason: "signature" });
  });

  it("is refused when its signature is in KMS's DER form rather than r||s", () => {
    const signed = `${encode({ alg: "ES256", kid: SYNC_KEY_ID })}.${encode(goodClaims())}`;
    const der = sign("sha256", Buffer.from(signed), keys.privateKey);
    expect(verifier.verify(`${signed}.${der.toString("base64url")}`)).toEqual({
      ok: false,
      reason: "signature",
    });
  });

  it("is refused when its payload was changed after signing", () => {
    const [header, , signature] = signSyncToken(keys.privateKey, goodClaims()).split(".");
    const changed = encode(goodClaims({ manifest_sha256: "b".repeat(64) }));
    expect(verifier.verify(`${header}.${changed}.${signature}`)).toEqual({
      ok: false,
      reason: "signature",
    });
  });

  it("is refused once it has expired, allowing for clock difference", () => {
    const expired = goodClaims({ iat: NOW_SECONDS - 400, exp: NOW_SECONDS - 31 });
    expect(verifier.verify(signSyncToken(keys.privateKey, expired))).toEqual({
      ok: false,
      reason: "expired",
    });
    const justInside = goodClaims({ iat: NOW_SECONDS - 300, exp: NOW_SECONDS - 29 });
    expect(verifier.verify(signSyncToken(keys.privateKey, justInside)).ok).toBe(true);
  });

  it("is refused before it is valid", () => {
    const early = goodClaims({ iat: NOW_SECONDS + 60, exp: NOW_SECONDS + 300 });
    expect(verifier.verify(signSyncToken(keys.privateKey, early))).toEqual({
      ok: false,
      reason: "not_yet_valid",
    });
  });

  it("is refused when it lasts longer than five minutes", () => {
    const long = goodClaims({ iat: NOW_SECONDS - 10, exp: NOW_SECONDS + 3600 });
    expect(verifier.verify(signSyncToken(keys.privateKey, long))).toEqual({
      ok: false,
      reason: "lifetime",
    });
  });

  it("is refused when it is for another issuer or audience", () => {
    expect(verifier.verify(signSyncToken(keys.privateKey, goodClaims({ iss: "other" })))).toEqual({
      ok: false,
      reason: "issuer",
    });
    const audiences = ["other", [SYNC_AUDIENCE]];
    for (const aud of audiences) {
      expect(verifier.verify(signSyncToken(keys.privateKey, goodClaims({ aud })))).toEqual({
        ok: false,
        reason: "audience",
      });
    }
  });

  it("is refused when the token ID or manifest claims are missing or malformed", () => {
    const bad = [
      { jti: undefined },
      { jti: "short" },
      { manifest_key: "manifests/development/../x.json" },
      { manifest_key: "objects/abc" },
      { manifest_sha256: "A".repeat(64) },
      { manifest_sha256: undefined },
    ];
    for (const overrides of bad) {
      expect(verifier.verify(signSyncToken(keys.privateKey, goodClaims(overrides)))).toEqual({
        ok: false,
        reason: "claims",
      });
    }
  });
});

describe("parseP256PublicKey", () => {
  it("reads a PEM public key, with line breaks written as \\n", () => {
    const pem = syncKeys().publicPem.replaceAll("\n", "\\n");
    expect(parseP256PublicKey(pem).asymmetricKeyType).toBe("ec");
  });

  it("refuses a private key, an RSA key and another curve", () => {
    const privatePem = syncKeys().privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .publicKey.export({ type: "spki", format: "pem" })
      .toString();
    const p384 = generateKeyPairSync("ec", { namedCurve: "P-384" })
      .publicKey.export({ type: "spki", format: "pem" })
      .toString();
    for (const pem of [privatePem, rsa, p384, "not a key"]) {
      expect(() => parseP256PublicKey(pem)).toThrow(SyncTokenKeyError);
    }
  });
});

describe("parseManifestKey", () => {
  it("gives the environment and commit of a manifest's key", () => {
    const commit = commitSha();
    expect(parseManifestKey(manifestKey("production", commit))).toEqual({
      environment: "production",
      commit,
    });
  });

  it("refuses any other key", () => {
    for (const key of [
      "manifests/staging/" + "a".repeat(40) + ".json",
      "manifests/development/" + "a".repeat(39) + ".json",
      "manifests/development/" + "A".repeat(40) + ".json",
      "/manifests/development/" + "a".repeat(40) + ".json",
    ]) {
      expect(parseManifestKey(key)).toBeUndefined();
    }
  });
});
