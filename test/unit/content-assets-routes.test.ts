import { generateKeyPairSync } from "node:crypto";
import { request } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { createJwtIdentity } from "../../src/editing/jwt-identity.js";
import { signToken } from "../../src/editing/jwt-signer.js";
import { createJwtVerifier } from "../../src/editing/jwt-verifier.js";
import { createPreviewSigner } from "../../src/editing/preview-signing.js";
import { createSession } from "../../src/editing/sign-in/session.js";
import type { SignInProvider } from "../../src/editing/sign-in/sign-in-provider.js";
import { silentLogger } from "../../src/lib/logger.js";
import { createContentAssetService } from "../../src/services/content-sync/content-asset-service.js";
import { fakeCatalogue } from "./catalogue-fixtures.js";
import { fakeContent } from "./content-fixtures.js";
import { imageBytes, MemoryAssets } from "./content-sync/fixtures.js";
import { fakeEditService } from "./editing/edit-fixtures.js";
import { noRedirects, startApp, testConfig, type RunningApp } from "./helpers.js";
import { noSearch } from "./search-fixtures.js";

vi.setConfig({ testTimeout: 30_000 });

// The images are served from an assets bucket in memory. The key pair is made
// when the tests run and thrown away after, and the sign-in provider is a stub.

const ISSUER = "hub-test";
const AUDIENCE = "hub.test";

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKey = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const publicKey = pair.publicKey.export({ type: "spki", format: "pem" }).toString();

const provider: SignInProvider = {
  check: () => Promise.resolve(),
  start: () => Promise.reject(new Error("not used")),
  finish: () => Promise.reject(new Error("not used")),
};

const assets = new MemoryAssets();
const PNG = imageBytes("png", "chart");

function app(options: { signIn: boolean; assets: boolean }) {
  return createApp({
    config: testConfig,
    logger: silentLogger,
    catalogue: fakeCatalogue(),
    content: fakeContent(),
    redirects: noRedirects,
    search: noSearch,
    ...(options.assets ? { contentAssets: createContentAssetService(assets) } : {}),
    editing: {
      identity: createJwtIdentity({
        verifier: createJwtVerifier({ publicKey, issuer: ISSUER, audience: AUDIENCE }),
        users: {
          getByEmail: () => Promise.resolve(undefined),
          update: () => Promise.reject(new Error("not used")),
        },
      }),
      service: fakeEditService(),
      previewSigner: createPreviewSigner({ secret: "content-assets-test-secret-".padEnd(40, "x") }),
      ...(options.signIn
        ? {
            signIn: {
              provider,
              session: createSession({
                privateKey,
                issuer: ISSUER,
                audience: AUDIENCE,
                secure: false,
              }),
              secure: false,
            },
          }
        : {}),
    },
  });
}

/** The cookie of someone who is signed in, with no role beyond reading. */
function signedInCookie(): string {
  const now = Math.floor(Date.now() / 1000);
  const token = signToken(
    { email: "reader@example.com", iss: ISSUER, aud: AUDIENCE, iat: now, exp: now + 600 },
    privateKey,
  );
  return `HUB_SESSION=${token}`;
}

let guarded: RunningApp;
let withoutAssets: RunningApp;

beforeAll(async () => {
  await assets.put("images/policies/chart.png", PNG, "image/png");
  await assets.put("images/guidance/loop.gif", imageBytes("gif"), "image/gif");
  guarded = await startApp(app({ signIn: true, assets: true }));
  withoutAssets = await startApp(app({ signIn: true, assets: false }));
});

afterAll(async () => {
  await guarded.close();
  await withoutAssets.close();
});

function get(path: string, cookie?: string, running: RunningApp = guarded): Promise<Response> {
  return fetch(`${running.baseUrl}${path}`, {
    redirect: "manual",
    ...(cookie === undefined ? {} : { headers: { cookie } }),
  });
}

/**
 * Sends the path exactly as given. fetch tidies "%2e%2e" into a dot segment
 * before it sends, which would hide what the server does with it.
 */
function rawGet(
  path: string,
  cookie: string,
): Promise<{ status: number; type: string | undefined }> {
  const { port } = new URL(guarded.baseUrl);
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, method: "GET", headers: { cookie } },
      (res) => {
        res.resume();
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, type: res.headers["content-type"] });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("GET /content-assets/", () => {
  it("sends someone who isn't signed in to sign in, and gives them no image", async () => {
    const response = await get("/content-assets/policies/chart.png");

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toMatch(/^\/sign-in/);
    expect(response.headers.get("content-type")).not.toMatch(/^image\//);
  });

  it("refuses a token that isn't signed with the Hub's key", async () => {
    const now = Math.floor(Date.now() / 1000);
    const forged = signToken(
      { email: "reader@example.com", iss: ISSUER, aud: AUDIENCE, iat: now, exp: now + 600 },
      generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey,
    );
    const response = await get("/content-assets/policies/chart.png", `HUB_SESSION=${forged}`);

    expect(response.status).toBe(303);
    expect(response.headers.get("content-type")).not.toMatch(/^image\//);
  });

  it("gives an image to someone who is signed in, as that type and never to be run or shared", async () => {
    const response = await get("/content-assets/policies/chart.png", signedInCookie());

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toBe(
      "default-src 'none'; sandbox; frame-ancestors 'none'",
    );
    expect(response.headers.get("cache-control")).toMatch(/^private,/);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG);
  });

  it("takes the type from the extension, whatever the bucket says", async () => {
    await assets.put("images/guidance/odd.png", imageBytes("png"), "text/html");
    const response = await get("/content-assets/guidance/odd.png", signedInCookie());

    expect(response.headers.get("content-type")).toBe("image/png");
  });

  it("is page not found for an image the bucket doesn't have", async () => {
    const response = await get("/content-assets/policies/missing.png", signedInCookie());

    expect(response.status).toBe(404);
  });

  it.each([
    "/content-assets/policies/chart.svg",
    "/content-assets/unknown/chart.png",
    "/content-assets/",
  ])("is page not found for %s, which is no image's address", async (path) => {
    const response = await get(path, signedInCookie());

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).not.toMatch(/^image\//);
  });

  it.each([
    "/content-assets/policies/%2e%2e/guidance/loop.gif",
    "/content-assets/policies/..%2fguidance%2floop.gif",
    "/content-assets/%2e%2e/policies/chart.png",
    "/content-assets/policies/%252e%252e/guidance/loop.gif",
    "/content-assets/policies/chart.png%00.png",
  ])("never reaches another image through %s", async (path) => {
    const { status, type } = await rawGet(path, signedInCookie());

    expect(status).not.toBe(200);
    expect(type).not.toMatch(/^image\//);
  });

  it("is page not found when the app has no assets bucket", async () => {
    const response = await get(
      "/content-assets/policies/chart.png",
      signedInCookie(),
      withoutAssets,
    );

    expect(response.status).toBe(404);
  });

  it("is a server error, not an image, when the bucket can't be read", async () => {
    const failing = await startApp(
      createApp({
        config: testConfig,
        logger: silentLogger,
        catalogue: fakeCatalogue(),
        content: fakeContent(),
        redirects: noRedirects,
        search: noSearch,
        contentAssets: createContentAssetService({
          get: () => Promise.reject(new Error("the bucket is unreachable")),
        }),
      }),
    );
    try {
      const response = await get("/content-assets/policies/chart.png", undefined, failing);
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain("unreachable");
    } finally {
      await failing.close();
    }
  });
});
