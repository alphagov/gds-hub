import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { MANIFEST_SHA256 } from "./manifest.js";

// Checks the token the content sync Lambda sends to POST /internal/content-sync.
// The Lambda signs it with a KMS key (ECC_NIST_P256, ECDSA_SHA_256), and
// sends the signature as the raw 64-byte r||s that JWS expects, not KMS's DER.
//
// Written with Node's own crypto, so the only algorithm it can accept is ES256
// with the configured key and key ID. A token that says "none", HS256 or
// anything else is refused before its signature is looked at.

/** Seconds allowed either way for the Lambda's clock and ours to differ. */
export const SYNC_TOKEN_CLOCK_TOLERANCE_SECONDS = 30;
/** The longest a token may be valid for, from iat to exp. The Lambda gives 5 minutes. */
export const SYNC_TOKEN_MAX_LIFETIME_SECONDS = 300;
/** Far larger than any real token, so a huge one is refused before it is parsed. */
const MAX_TOKEN_LENGTH = 4096;
/** An ES256 signature: r and s, 32 bytes each. */
const SIGNATURE_BYTES = 64;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
/** A token ID: a UUID or similar. 128 is the length of content_sync_seen_jtis.jti. */
const JTI = /^[A-Za-z0-9_-]{16,128}$/;
/** Where the workflow writes a manifest: manifests/<environment>/<commit SHA>.json. */
const MANIFEST_KEY = /^manifests\/(development|production)\/([0-9a-f]{40})\.json$/;

/** Why a token was refused. Safe to log: it never includes anything from the token. */
export type SyncTokenRefusal =
  | "malformed"
  | "algorithm"
  | "key_id"
  | "signature"
  | "expired"
  | "not_yet_valid"
  | "lifetime"
  | "issuer"
  | "audience"
  | "claims";

/** What a checked token says. */
export interface SyncTokenClaims {
  /** Single use: the endpoint records it and refuses it a second time. */
  readonly jti: string;
  /** When the token expires. Its jti need only be kept until then. */
  readonly expiresAt: Date;
  /** The manifest's key in the upload bucket. */
  readonly manifestKey: string;
  /** The SHA-256 of the manifest, as the Lambda read it. */
  readonly manifestSha256: string;
}

export type SyncTokenVerification =
  | { readonly ok: true; readonly claims: SyncTokenClaims }
  | { readonly ok: false; readonly reason: SyncTokenRefusal };

export interface SyncTokenVerifier {
  verify(token: string): SyncTokenVerification;
}

export interface SyncTokenVerifierOptions {
  /** The KMS key's public key, as PEM. */
  readonly publicKey: string;
  /** The key ID the token's header must name. */
  readonly keyId: string;
  readonly issuer: string;
  readonly audience: string;
  /** The time now, in milliseconds. For tests. */
  readonly now?: () => number;
}

/** A public key that can't be used to check sync tokens. The message never includes the key. */
export class SyncTokenKeyError extends Error {
  override readonly name = "SyncTokenKeyError";
}

/**
 * Reads a PEM P-256 public key. Line breaks written as "\n" (as an environment
 * variable often holds them) are accepted. Throws SyncTokenKeyError for
 * anything else, including a private key.
 */
export function parseP256PublicKey(pem: string): KeyObject {
  const text = pem.replaceAll("\\n", "\n").trim();
  if (!text.startsWith("-----BEGIN PUBLIC KEY-----")) {
    throw new SyncTokenKeyError("must be a PEM public key");
  }
  let key: KeyObject;
  try {
    key = createPublicKey(text);
  } catch {
    throw new SyncTokenKeyError("must be a PEM public key");
  }
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new SyncTokenKeyError("must be an elliptic curve public key on P-256");
  }
  return key;
}

/** The environment and commit a manifest key names, or undefined if it isn't one. */
export function parseManifestKey(
  key: string,
): { readonly environment: string; readonly commit: string } | undefined {
  const match = MANIFEST_KEY.exec(key);
  if (match === null) return undefined;
  const [, environment = "", commit = ""] = match;
  return { environment, commit };
}

function decodeJson(part: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function isTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function createSyncTokenVerifier(options: SyncTokenVerifierOptions): SyncTokenVerifier {
  const key = parseP256PublicKey(options.publicKey);
  const now = options.now ?? Date.now;
  const refuse = (reason: SyncTokenRefusal): SyncTokenVerification => ({ ok: false, reason });

  return {
    verify(token) {
      if (token.length > MAX_TOKEN_LENGTH) return refuse("malformed");
      const parts = token.split(".");
      if (parts.length !== 3 || !parts.every((part) => BASE64URL.test(part))) {
        return refuse("malformed");
      }
      const [headerPart = "", payloadPart = "", signaturePart = ""] = parts;

      const header = decodeJson(headerPart);
      if (header === undefined) return refuse("malformed");
      // Only ES256, whatever the token asks for. A "crit" header asks for
      // rules this code doesn't know, so it is refused too. A key given in
      // the header ("jwk", "jku", "x5u", "x5c") is never used, and refused.
      if (header.alg !== "ES256" || "crit" in header) return refuse("algorithm");
      if (["jwk", "jku", "x5u", "x5c"].some((name) => name in header)) return refuse("algorithm");
      if (header.typ !== undefined && header.typ !== "JWT") return refuse("algorithm");
      if (header.kid !== options.keyId) return refuse("key_id");

      const signature = Buffer.from(signaturePart, "base64url");
      if (signature.length !== SIGNATURE_BYTES) return refuse("signature");
      const signed = Buffer.from(`${headerPart}.${payloadPart}`, "ascii");
      let valid: boolean;
      try {
        valid = verify("sha256", signed, { key, dsaEncoding: "ieee-p1363" }, signature);
      } catch {
        valid = false;
      }
      if (!valid) return refuse("signature");

      // Nothing is read from the payload until the signature has been checked.
      const payload = decodeJson(payloadPart);
      if (payload === undefined) return refuse("malformed");

      const seconds = now() / 1000;
      const { exp, iat, nbf } = payload;
      if (!isTime(exp) || !isTime(iat)) return refuse("malformed");
      if (seconds >= exp + SYNC_TOKEN_CLOCK_TOLERANCE_SECONDS) return refuse("expired");
      if (seconds + SYNC_TOKEN_CLOCK_TOLERANCE_SECONDS < iat) return refuse("not_yet_valid");
      if (nbf !== undefined) {
        if (!isTime(nbf)) return refuse("malformed");
        if (seconds + SYNC_TOKEN_CLOCK_TOLERANCE_SECONDS < nbf) return refuse("not_yet_valid");
      }
      if (exp <= iat || exp - iat > SYNC_TOKEN_MAX_LIFETIME_SECONDS) return refuse("lifetime");
      // A single audience only: the token is for this endpoint and nothing else.
      if (payload.iss !== options.issuer) return refuse("issuer");
      if (payload.aud !== options.audience) return refuse("audience");

      const { jti, manifest_key: manifestKey, manifest_sha256: manifestSha256 } = payload;
      if (
        typeof jti !== "string" ||
        !JTI.test(jti) ||
        typeof manifestKey !== "string" ||
        parseManifestKey(manifestKey) === undefined ||
        typeof manifestSha256 !== "string" ||
        !MANIFEST_SHA256.test(manifestSha256)
      ) {
        return refuse("claims");
      }
      return {
        ok: true,
        claims: {
          jti,
          expiresAt: new Date((exp + SYNC_TOKEN_CLOCK_TOLERANCE_SECONDS) * 1000),
          manifestKey,
          manifestSha256,
        },
      };
    },
  };
}
