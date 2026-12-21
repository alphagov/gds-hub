import { createPublicKey, verify, type KeyObject } from "node:crypto";

// Checks the JWT the app puts in the HUB_SESSION cookie when someone signs in (spec
// in docs/editing.md). Written with Node's own crypto, so the only algorithm
// it can ever accept is RS256 with the configured public key: a token that
// says "none", HS256 or anything else is refused before its signature is
// looked at.

/** Seconds allowed either way for clocks that differ, such as the identity provider's and ours. */
export const CLOCK_TOLERANCE_SECONDS = 30;
/** Far larger than any real token, so a huge cookie is refused before it is parsed. */
const MAX_TOKEN_LENGTH = 8192;
const MIN_RSA_MODULUS_BITS = 2048;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** Why a token was refused. Safe to log: it never includes anything from the token. */
export type JwtRefusal =
  | "malformed"
  | "algorithm"
  | "signature"
  | "expired"
  | "not_yet_valid"
  | "issuer"
  | "audience"
  | "email";

/** What a checked token says about the person. */
export interface JwtClaims {
  readonly email: string;
  readonly name?: string;
  /** When the person signed in (`auth_time`), in seconds. Only the app's own sign-in sets it. */
  readonly authTime?: number;
}

export type JwtVerification =
  | { readonly ok: true; readonly claims: JwtClaims }
  | { readonly ok: false; readonly reason: JwtRefusal };

export interface JwtVerifier {
  verify(token: string): JwtVerification;
}

export interface JwtVerifierOptions {
  /** The public key of the key that signs the token, as PEM. */
  readonly publicKey: string;
  readonly issuer: string;
  readonly audience: string;
  /** The time now, in milliseconds. For tests. */
  readonly now?: () => number;
}

/** A public key that can't be used to check tokens. The message never includes the key. */
export class JwtKeyError extends Error {
  override readonly name = "JwtKeyError";
}

/**
 * Reads a PEM RSA public key of at least 2048 bits. Line breaks written as
 * "\n" (as an environment variable often holds them) are accepted. Throws
 * JwtKeyError for anything else, including a private key.
 */
export function parseRsaPublicKey(pem: string): KeyObject {
  const text = pem.replaceAll("\\n", "\n").trim();
  if (!text.startsWith("-----BEGIN PUBLIC KEY-----")) {
    throw new JwtKeyError("must be a PEM public key");
  }
  let key: KeyObject;
  try {
    key = createPublicKey(text);
  } catch {
    throw new JwtKeyError("must be a PEM public key");
  }
  const bits = key.asymmetricKeyDetails?.modulusLength;
  if (key.asymmetricKeyType !== "rsa" || bits === undefined || bits < MIN_RSA_MODULUS_BITS) {
    throw new JwtKeyError(`must be an RSA public key of at least ${MIN_RSA_MODULUS_BITS} bits`);
  }
  return key;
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

function hasAudience(aud: unknown, audience: string): boolean {
  if (typeof aud === "string") return aud === audience;
  return Array.isArray(aud) && aud.length > 0 && aud.every((item) => typeof item === "string")
    ? aud.includes(audience)
    : false;
}

export function createJwtVerifier(options: JwtVerifierOptions): JwtVerifier {
  const key = parseRsaPublicKey(options.publicKey);
  const now = options.now ?? Date.now;
  const refuse = (reason: JwtRefusal): JwtVerification => ({ ok: false, reason });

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
      // Only RS256, whatever the token asks for. A "crit" header asks for
      // rules this code doesn't know, so it is refused too.
      if (header.alg !== "RS256" || "crit" in header) return refuse("algorithm");
      if (header.typ !== undefined && header.typ !== "JWT") return refuse("algorithm");

      const signed = Buffer.from(`${headerPart}.${payloadPart}`, "ascii");
      const signature = Buffer.from(signaturePart, "base64url");
      let valid: boolean;
      try {
        valid = verify("RSA-SHA256", signed, key, signature);
      } catch {
        valid = false;
      }
      if (!valid) return refuse("signature");

      // Nothing is read from the payload until the signature has been checked.
      const payload = decodeJson(payloadPart);
      if (payload === undefined) return refuse("malformed");

      const seconds = now() / 1000;
      if (!isTime(payload.exp)) return refuse("malformed");
      if (seconds >= payload.exp + CLOCK_TOLERANCE_SECONDS) return refuse("expired");
      if (payload.nbf !== undefined) {
        if (!isTime(payload.nbf)) return refuse("malformed");
        if (seconds + CLOCK_TOLERANCE_SECONDS < payload.nbf) return refuse("not_yet_valid");
      }
      if (payload.iat !== undefined) {
        if (!isTime(payload.iat)) return refuse("malformed");
        if (seconds + CLOCK_TOLERANCE_SECONDS < payload.iat) return refuse("not_yet_valid");
      }
      if (payload.iss !== options.issuer) return refuse("issuer");
      if (!hasAudience(payload.aud, options.audience)) return refuse("audience");

      const { email, name, auth_time: authTime } = payload;
      if (typeof email !== "string" || email.trim() === "") return refuse("email");
      if (authTime !== undefined && !isTime(authTime)) return refuse("malformed");
      return {
        ok: true,
        claims: {
          email,
          ...(typeof name === "string" ? { name } : {}),
          ...(authTime === undefined ? {} : { authTime }),
        },
      };
    },
  };
}
