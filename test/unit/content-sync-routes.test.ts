import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import {
  createSyncTokenVerifier,
  type SyncTokenClaims,
} from "../../src/content-sync/sync-token.js";
import { createAttemptLimiter } from "../../src/lib/attempt-limiter.js";
import { silentLogger } from "../../src/lib/logger.js";
import { CONTENT_SYNC_PATH } from "../../src/routes/content-sync.js";
import type { AcceptResult } from "../../src/services/content-sync/content-sync-service.js";
import { fakeCatalogue } from "./catalogue-fixtures.js";
import { fakeContent } from "./content-fixtures.js";
import {
  manifestKey,
  signSyncToken,
  SYNC_AUDIENCE,
  SYNC_ISSUER,
  SYNC_KEY_ID,
  syncKeys,
  type SyncKeys,
} from "./content-sync/fixtures.js";
import { noRedirects, startApp, testConfig, type RunningApp } from "./helpers.js";
import { noSearch } from "./search-fixtures.js";

function appWith(contentSync?: Parameters<typeof createApp>[0]["contentSync"]) {
  return createApp({
    config: testConfig,
    logger: silentLogger,
    catalogue: fakeCatalogue(),
    content: fakeContent(),
    search: noSearch,
    redirects: noRedirects,
    ...(contentSync === undefined ? {} : { contentSync }),
  });
}

describe("POST /internal/content-sync", () => {
  let keys: SyncKeys;
  let running: RunningApp;
  /** What the fake service gives next, or the error it rejects with. */
  let next: AcceptResult | Error;
  const accepted: SyncTokenClaims[] = [];

  function token(overrides: Record<string, unknown> = {}, signer: SyncKeys = keys): string {
    const now = Math.floor(Date.now() / 1000);
    return signSyncToken(signer.privateKey, {
      iss: SYNC_ISSUER,
      aud: SYNC_AUDIENCE,
      iat: now,
      exp: now + 300,
      jti: "6c1f0e2a-3b4d-4e5f-8a9b-0c1d2e3f4a5b",
      manifest_key: manifestKey("development", "d".repeat(40)),
      manifest_sha256: "e".repeat(64),
      ...overrides,
    });
  }

  function post(authorization?: string): Promise<Response> {
    return fetch(`${running.baseUrl}${CONTENT_SYNC_PATH}`, {
      method: "POST",
      headers: authorization === undefined ? {} : { authorization },
    });
  }

  beforeAll(async () => {
    keys = syncKeys();
    running = await startApp(
      appWith({
        verifier: createSyncTokenVerifier({
          publicKey: keys.publicPem,
          keyId: SYNC_KEY_ID,
          issuer: SYNC_ISSUER,
          audience: SYNC_AUDIENCE,
        }),
        service: {
          accept: (claims) => {
            accepted.push(claims);
            return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
          },
        },
      }),
    );
  });

  afterAll(async () => {
    await running.close();
  });

  it("queues the manifest a valid token names, and says so without caching", async () => {
    next = { outcome: "accepted", runId: 41 };
    const response = await post(`Bearer ${token()}`);
    expect(response.status).toBe(202);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "accepted", runId: 41 });
    expect(accepted.at(-1)?.manifestKey).toBe(manifestKey("development", "d".repeat(40)));
  });

  it("gives the same 401 for a missing, malformed or wrongly signed token", async () => {
    const before = accepted.length;
    const otherKeys = syncKeys();
    // Every claim is right: only the key is wrong.
    const wrongKey = token({}, otherKeys);
    const refused = [undefined, "Bearer", "Basic abc", `Bearer ${wrongKey}`, `Bearer ${token()} x`];
    for (const authorization of refused) {
      const response = await post(authorization);
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ status: "unauthorised" });
    }
    expect(accepted).toHaveLength(before);
  });

  it("refuses an expired token without asking the service", async () => {
    const before = accepted.length;
    const old = Math.floor(Date.now() / 1000) - 1000;
    const response = await post(`Bearer ${token({ iat: old, exp: old + 60 })}`);
    expect(response.status).toBe(401);
    expect(accepted).toHaveLength(before);
  });

  it("says a token was already used, so the Lambda doesn't retry it", async () => {
    next = { outcome: "replayed" };
    const response = await post(`Bearer ${token()}`);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ status: "replayed" });
  });

  it("says why a manifest was refused", async () => {
    next = { outcome: "refused", reason: "mode", runId: 7 };
    const response = await post(`Bearer ${token()}`);
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ status: "refused", reason: "mode", runId: 7 });
  });

  it("asks the Lambda to try again when S3 can't be read", async () => {
    next = { outcome: "unavailable" };
    const response = await post(`Bearer ${token()}`);
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("30");
  });

  it("asks the Lambda to try again when the manifest couldn't be accepted", async () => {
    next = new Error("the database is unavailable");
    const response = await post(`Bearer ${token()}`);
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "unavailable" });
  });

  it("is page not found for any other method", async () => {
    const response = await fetch(`${running.baseUrl}${CONTENT_SYNC_PATH}`);
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

describe("POST /internal/content-sync when the sync isn't configured", () => {
  let running: RunningApp;

  beforeAll(async () => {
    running = await startApp(appWith());
  });

  afterAll(async () => {
    await running.close();
  });

  it("is page not found", async () => {
    const response = await fetch(`${running.baseUrl}${CONTENT_SYNC_PATH}`, { method: "POST" });
    expect(response.status).toBe(404);
  });
});

describe("POST /internal/content-sync after too many failed tokens", () => {
  let keys: SyncKeys;
  let running: RunningApp;
  let calls = 0;

  function post(authorization: string): Promise<Response> {
    return fetch(`${running.baseUrl}${CONTENT_SYNC_PATH}`, {
      method: "POST",
      headers: { authorization },
    });
  }

  beforeAll(async () => {
    keys = syncKeys();
    running = await startApp(
      appWith({
        verifier: createSyncTokenVerifier({
          publicKey: keys.publicPem,
          keyId: SYNC_KEY_ID,
          issuer: SYNC_ISSUER,
          audience: SYNC_AUDIENCE,
        }),
        service: {
          accept: () => {
            calls += 1;
            return Promise.resolve({ outcome: "accepted", runId: 1 });
          },
        },
        limiter: createAttemptLimiter({ maxFailures: 3, windowMs: 60_000 }),
      }),
    );
  });

  afterAll(async () => {
    await running.close();
  });

  it("answers 429 with Retry-After, even for a valid token", async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await post("Bearer not-a-token")).status).toBe(401);
    }
    const now = Math.floor(Date.now() / 1000);
    const valid = signSyncToken(keys.privateKey, {
      iss: SYNC_ISSUER,
      aud: SYNC_AUDIENCE,
      iat: now,
      exp: now + 300,
      jti: "6c1f0e2a-3b4d-4e5f-8a9b-0c1d2e3f4a5b",
      manifest_key: manifestKey("development", "d".repeat(40)),
      manifest_sha256: "e".repeat(64),
    });
    const response = await post(`Bearer ${valid}`);
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "rate-limited" });
    expect(calls).toBe(0);
  });
});
