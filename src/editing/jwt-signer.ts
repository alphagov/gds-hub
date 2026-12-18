import { createPrivateKey, createPublicKey, sign, type KeyObject } from "node:crypto";
import { JwtKeyError, parseRsaPublicKey } from "./jwt-verifier.js";

// Makes the RS256 tokens that the HUB_SESSION cookie holds. The app signs one when
// someone signs in (src/editing/sign-in/session.ts), and `npm run dev:token`
// and the tests sign them too.

export interface TokenClaims {
  readonly email?: string;
  readonly name?: string;
  readonly iss?: string;
  readonly aud?: string | readonly string[];
  /** Seconds since 1970. */
  readonly iat?: number;
  readonly nbf?: number;
  readonly exp?: number;
  readonly [claim: string]: unknown;
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

/** Signs claims with an RSA private key (a KeyObject or PEM), as an RS256 JWT. */
export function signToken(claims: TokenClaims, privateKey: KeyObject | string): string {
  const key = typeof privateKey === "string" ? createPrivateKey(privateKey) : privateKey;
  const signed = `${encode({ alg: "RS256", typ: "JWT" })}.${encode(claims)}`;
  const signature = sign("RSA-SHA256", Buffer.from(signed, "ascii"), key);
  return `${signed}.${signature.toString("base64url")}`;
}

/**
 * Reads a PEM RSA private key of at least 2048 bits. Line breaks written as
 * "\n" are accepted. Gives the key as PEM with real line breaks, and its
 * public key. Throws JwtKeyError for anything else. The message never
 * includes the key.
 */
export function parseRsaPrivateKey(pem: string): { privateKey: string; publicKey: string } {
  const text = pem.replaceAll("\\n", "\n").trim();
  if (!text.startsWith("-----BEGIN PRIVATE KEY-----")) {
    throw new JwtKeyError("must be a PEM private key");
  }
  let key: KeyObject;
  try {
    key = createPrivateKey(text);
  } catch {
    throw new JwtKeyError("must be a PEM private key");
  }
  const publicKey = createPublicKey(key).export({ type: "spki", format: "pem" }).toString();
  try {
    parseRsaPublicKey(publicKey);
  } catch {
    throw new JwtKeyError("must be an RSA private key of at least 2048 bits");
  }
  return { privateKey: text, publicKey };
}
