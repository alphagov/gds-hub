import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { signToken } from "./jwt-signer.js";

// Keys and tokens for trying the editor and admin views on a developer's
// machine without signing in with Google. The keys live in the git-ignored
// .local-keys/ folder and are never used anywhere else.

/** The issuer of every local token. No real environment uses it, so its tokens pass nowhere else. */
export const LOCAL_ISSUER = "gds-hub-local";
/** The audience local tokens are made for, unless EDIT_JWT_AUDIENCE says otherwise. */
export const LOCAL_AUDIENCE = "localhost";
/** How long a local token works for: a working day. */
export const LOCAL_TOKEN_LIFETIME_SECONDS = 8 * 60 * 60;

const PRIVATE_KEY_FILE = "private.pem";
const PUBLIC_KEY_FILE = "public.pem";

export interface LocalKeys {
  readonly privateKey: string;
  readonly publicKey: string;
  /** True if they were made just now. */
  readonly created: boolean;
}

/** Reads the key pair in `dir`, making one first if there is none. */
export function ensureLocalKeys(dir: string): LocalKeys {
  const privatePath = join(dir, PRIVATE_KEY_FILE);
  const publicPath = join(dir, PUBLIC_KEY_FILE);
  if (existsSync(privatePath) && existsSync(publicPath)) {
    return {
      privateKey: readFileSync(privatePath, "utf8"),
      publicKey: readFileSync(publicPath, "utf8"),
      created: false,
    };
  }
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(privatePath, privateKey, { mode: 0o600 });
  writeFileSync(publicPath, publicKey, { mode: 0o644 });
  return { privateKey, publicKey, created: true };
}

/** The lines to add to .env so the app checks local tokens. The private key is on one line. */
export function localEnvSettings(privateKey: string, audience = LOCAL_AUDIENCE): string[] {
  return [
    "EDIT_MODE=jwt",
    `EDIT_JWT_ISSUER=${LOCAL_ISSUER}`,
    `EDIT_JWT_AUDIENCE=${audience}`,
    `EDIT_JWT_PRIVATE_KEY="${privateKey.trim().replaceAll("\n", "\\n")}"`,
  ];
}

export interface LocalTokenOptions {
  readonly email: string;
  readonly name?: string | undefined;
  readonly audience?: string | undefined;
  /** Seconds since 1970. For tests. */
  readonly now?: number;
}

/** A token like the app makes when someone signs in, signed with the local private key. */
export function localToken(privateKey: string, options: LocalTokenOptions): string {
  const now = options.now ?? Math.floor(Date.now() / 1000);
  return signToken(
    {
      email: options.email,
      ...(options.name === undefined ? {} : { name: options.name }),
      iss: LOCAL_ISSUER,
      aud: options.audience ?? LOCAL_AUDIENCE,
      iat: now,
      auth_time: now,
      exp: now + LOCAL_TOKEN_LIFETIME_SECONDS,
    },
    privateKey,
  );
}
