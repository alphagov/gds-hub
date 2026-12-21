import { generateKeyPairSync } from "node:crypto";
import type { BrowserContext } from "@playwright/test";
import { signToken } from "../../../src/editing/jwt-signer.js";

// Signed tokens for the end-to-end tests of sign-in (EDIT_MODE=jwt). The key
// pair is made when the tests start and only kept in this process's
// environment, which Playwright's workers inherit. It is never written to
// disk or printed, and no real key is ever used.

export const E2E_ISSUER = "gds-hub-e2e";
export const E2E_AUDIENCE = "localhost";
/** The domain of the seed's people, which the mock OIDC server signs in. */
export const E2E_SIGN_IN_DOMAIN = "example.com";

const PRIVATE_KEY_VARIABLE = "E2E_JWT_PRIVATE_KEY";
const PUBLIC_KEY_VARIABLE = "E2E_JWT_PUBLIC_KEY";

/**
 * The private key for the signed-in test server, which signs its sessions.
 * Called by playwright.config.ts, which Playwright loads in the runner and
 * again in every worker: the first call makes the pair, and the workers find
 * it in the environment.
 */
export function e2ePrivateKey(): string {
  const existing = process.env[PRIVATE_KEY_VARIABLE];
  if (existing !== undefined && process.env[PUBLIC_KEY_VARIABLE] !== undefined) return existing;
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  process.env[PRIVATE_KEY_VARIABLE] = privateKey;
  process.env[PUBLIC_KEY_VARIABLE] = publicKey;
  return privateKey;
}

/** People in the synthetic seed (src/db/seed/seed-data.ts). */
export const SEED_PEOPLE = {
  admin: { email: "avery.admin@example.com", name: "Avery Admin" },
  editor: { email: "eden.editor@example.com", name: "Eden Editor" },
  viewer: { email: "val.viewer@example.com", name: "Val Viewer" },
} as const;

export interface Person {
  readonly email: string;
  readonly name?: string;
}

/** A token like the one the app makes at sign-in, valid for an hour, signed in `signedInAgo` seconds ago. */
export function tokenFor(person: Person, signedInAgo = 0): string {
  const privateKey = process.env[PRIVATE_KEY_VARIABLE];
  if (privateKey === undefined) throw new Error("the e2e key pair has not been made");
  const now = Math.floor(Date.now() / 1000);
  return signToken(
    {
      email: person.email,
      ...(person.name === undefined ? {} : { name: person.name }),
      iss: E2E_ISSUER,
      aud: E2E_AUDIENCE,
      iat: now,
      auth_time: now - signedInAgo,
      exp: now + 3600,
    },
    privateKey,
  );
}

/** Signs the browser in as `person` without going through Google, by setting the HUB_SESSION cookie. */
export async function signInAs(
  context: BrowserContext,
  baseURL: string,
  person: Person,
  signedInAgo = 0,
): Promise<void> {
  await context.clearCookies();
  await context.addCookies([
    {
      name: "HUB_SESSION",
      value: tokenFor(person, signedInAgo),
      url: baseURL,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
}
