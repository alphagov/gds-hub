import { createPrivateKey, sign, type KeyObject } from "node:crypto";

// Makes RS256 tokens in the shape the Lambda@Edge sign-in will make them, for
// `npm run dev:token` and the tests. The app itself never signs a token: in
// AWS it only has the public key.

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
