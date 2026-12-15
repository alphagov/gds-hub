import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../../src/config.js";
import { createJwtVerifier } from "../../../src/editing/jwt-verifier.js";
import {
  ensureLocalKeys,
  LOCAL_AUDIENCE,
  LOCAL_ISSUER,
  localEnvSettings,
  localToken,
} from "../../../src/editing/local-tokens.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "hub-local-keys-"));
  dirs.push(dir);
  return join(dir, ".local-keys");
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("local keys", () => {
  it("makes a key pair once, keeping the private key readable only by its owner", () => {
    const dir = tempDir();
    const first = ensureLocalKeys(dir);
    const second = ensureLocalKeys(dir);

    expect(first.created).toBe(true);
    expect(second).toEqual({ ...first, created: false });
    expect(statSync(join(dir, "private.pem")).mode & 0o077).toBe(0);
  });
});

describe("local tokens", () => {
  it("pass the app's check with the settings printed for .env", () => {
    const keys = ensureLocalKeys(tempDir());
    const env = Object.fromEntries(
      localEnvSettings(keys.privateKey).map((line) => {
        const [name = "", ...rest] = line.split("=");
        return [name, rest.join("=").replace(/^"|"$/g, "")];
      }),
    );
    const config = loadConfig({
      DATABASE_URL: "postgres://user:pass@localhost:5432/test",
      PREVIEW_SIGNING_SECRET: "a-local-preview-secret-for-tests-0123456789",
      ...env,
    });
    if (config.editMode !== "jwt") throw new Error("expected jwt mode");

    const verifier = createJwtVerifier(config.jwt);
    const now = Math.floor(Date.now() / 1000);
    const token = localToken(keys.privateKey, {
      email: "eden.editor@example.com",
      name: "Eden",
      now,
    });

    expect(verifier.verify(token)).toEqual({
      ok: true,
      claims: { email: "eden.editor@example.com", name: "Eden", authTime: now },
    });
  });

  it("are refused by a check that expects another issuer", () => {
    const keys = ensureLocalKeys(tempDir());
    const verifier = createJwtVerifier({
      publicKey: keys.publicKey,
      issuer: "a-real-environment",
      audience: LOCAL_AUDIENCE,
    });
    expect(verifier.verify(localToken(keys.privateKey, { email: "x@example.com" }))).toEqual({
      ok: false,
      reason: "issuer",
    });
    expect(LOCAL_ISSUER).toBe("gds-hub-local");
  });

  it("stop working after a working day", () => {
    const keys = ensureLocalKeys(tempDir());
    const issuedAt = 1_800_000_000;
    const token = localToken(keys.privateKey, { email: "x@example.com", now: issuedAt });
    const at = (seconds: number) =>
      createJwtVerifier({
        publicKey: keys.publicKey,
        issuer: LOCAL_ISSUER,
        audience: LOCAL_AUDIENCE,
        now: () => seconds * 1000,
      }).verify(token).ok;

    expect(at(issuedAt + 7 * 3600)).toBe(true);
    expect(at(issuedAt + 9 * 3600)).toBe(false);
  });
});
