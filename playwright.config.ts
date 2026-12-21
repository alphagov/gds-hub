import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig, devices } from "@playwright/test";
import {
  E2E_AUDIENCE,
  E2E_ISSUER,
  E2E_SIGN_IN_DOMAIN,
  e2ePrivateKey,
} from "./test/e2e/support/tokens.js";

const PORT = Number(process.env.E2E_PORT ?? 3100);

// The e2e server's database, found the same way as vitest.config.ts and the
// db:* scripts: the environment first (as in CI), then .env, so a local
// database on a different port (DB_HOST_PORT) is the one the tests use.
function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  if (existsSync(".env")) {
    const fromFile = parseEnv(readFileSync(".env", "utf8")).DATABASE_URL;
    if (fromFile) return fromFile;
  }
  return "postgres://gdshub:gdshub@localhost:5432/gdshub";
}

const DATABASE_URL = databaseUrl();

const baseURL = `http://localhost:${PORT}`;

// A second app, on a database loaded from the synthetic migration fixtures,
// for the tests of migrated content (see test/e2e/support/serve-migrated.ts).
const MIGRATED_PORT = Number(process.env.E2E_MIGRATED_PORT ?? 3101);
const migratedBaseURL = `http://localhost:${MIGRATED_PORT}`;
const MIGRATED_SPECS = /migrated-.*\.spec\.ts/;

// A third app with sign-in switched on (EDIT_MODE=jwt), for the tests of who
// can edit and manage members, on its own seeded database (see
// test/e2e/support/serve-signed-in.ts). Its tokens are signed with a key pair
// made for this run (see test/e2e/support/tokens.ts).
const SIGNED_IN_PORT = Number(process.env.E2E_SIGNED_IN_PORT ?? 3102);
const signedInBaseURL = `http://localhost:${SIGNED_IN_PORT}`;
const SIGNED_IN_SPECS = /signed-in-.*\.spec\.ts/;
// A mock OIDC server that the third app signs people in with, standing in
// for Google (see test/e2e/support/serve-oidc.ts).
const OIDC_PORT = Number(process.env.E2E_OIDC_PORT ?? 3103);
const oidcURL = `http://localhost:${OIDC_PORT}`;

export default defineConfig({
  testDir: "test/e2e",
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL },
  // Tests run twice: once as normal and once with JavaScript turned off,
  // because every page must work without JavaScript. axe needs JavaScript to
  // run, so the accessibility spec scans the no-JavaScript version of each
  // page itself (by blocking the page's scripts) and only runs in "chromium".
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      testIgnore: [MIGRATED_SPECS, SIGNED_IN_SPECS],
    },
    {
      name: "chromium-no-js",
      use: { ...devices["Desktop Chrome"], javaScriptEnabled: false },
      testIgnore: ["accessibility.spec.ts", MIGRATED_SPECS, SIGNED_IN_SPECS],
    },
    // Sign-in, with and without JavaScript, against the third app.
    {
      name: "signed-in",
      use: { ...devices["Desktop Chrome"], baseURL: signedInBaseURL },
      testMatch: SIGNED_IN_SPECS,
    },
    {
      name: "signed-in-no-js",
      use: { ...devices["Desktop Chrome"], baseURL: signedInBaseURL, javaScriptEnabled: false },
      testMatch: SIGNED_IN_SPECS,
      testIgnore: "signed-in-accessibility.spec.ts",
    },
    // The migrated content tests run with and without JavaScript, against the
    // second app. As in the first app, axe only runs with JavaScript.
    {
      name: "migrated",
      use: { ...devices["Desktop Chrome"], baseURL: migratedBaseURL },
      testMatch: MIGRATED_SPECS,
    },
    {
      name: "migrated-no-js",
      use: { ...devices["Desktop Chrome"], baseURL: migratedBaseURL, javaScriptEnabled: false },
      testMatch: MIGRATED_SPECS,
      testIgnore: "migrated-accessibility.spec.ts",
    },
  ],
  webServer: [
    {
      command: "npm run build && npm start",
      url: `${baseURL}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: {
        NODE_ENV: "test",
        PORT: String(PORT),
        LOG_LEVEL: "warn",
        APP_VERSION: "e2e",
        DATABASE_URL,
        // The editing tests need unauthenticated test mode switched on.
        EDIT_MODE: "test",
        // A new secret each run, so none is ever written down.
        PREVIEW_SIGNING_SECRET: randomBytes(32).toString("hex"),
      },
    },
    {
      command: "node --import tsx test/e2e/support/serve-oidc.ts",
      url: `${oidcURL}/.well-known/openid-configuration`,
      // Never reused: its key is made when it starts.
      reuseExistingServer: false,
      timeout: 30_000,
      env: { PORT: String(OIDC_PORT) },
    },
    {
      // Playwright starts the servers in order, so the first has built the app.
      command: "node --import tsx test/e2e/support/serve-signed-in.ts",
      url: `${signedInBaseURL}/health`,
      // Never reused: a server left from an earlier run has that run's key.
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        NODE_ENV: "test",
        PORT: String(SIGNED_IN_PORT),
        LOG_LEVEL: "warn",
        APP_VERSION: "e2e",
        DATABASE_URL,
        EDIT_MODE: "jwt",
        EDIT_JWT_ISSUER: E2E_ISSUER,
        EDIT_JWT_AUDIENCE: E2E_AUDIENCE,
        EDIT_JWT_PRIVATE_KEY: e2ePrivateKey(),
        PREVIEW_SIGNING_SECRET: randomBytes(32).toString("hex"),
        SIGN_IN_ISSUER: oidcURL,
        SIGN_IN_CLIENT_ID: "gds-hub-e2e",
        SIGN_IN_CLIENT_SECRET: randomBytes(32).toString("hex"),
        SIGN_IN_ALLOWED_DOMAINS: E2E_SIGN_IN_DOMAIN,
        HUB_URL: signedInBaseURL,
      },
    },
    {
      command: "node --import tsx test/e2e/support/serve-migrated.ts",
      url: `${migratedBaseURL}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        NODE_ENV: "test",
        PORT: String(MIGRATED_PORT),
        LOG_LEVEL: "warn",
        APP_VERSION: "e2e",
        DATABASE_URL,
      },
    },
  ],
});
