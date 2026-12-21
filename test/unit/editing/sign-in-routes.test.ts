import { generateKeyPairSync } from "node:crypto";
import * as cheerio from "cheerio";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../../src/app.js";
import { createJwtIdentity } from "../../../src/editing/jwt-identity.js";
import { createJwtVerifier } from "../../../src/editing/jwt-verifier.js";
import { createPreviewSigner } from "../../../src/editing/preview-signing.js";
import { createSession } from "../../../src/editing/sign-in/session.js";
import type {
  PendingSignIn,
  SignInProvider,
  SignInResult,
} from "../../../src/editing/sign-in/sign-in-provider.js";
import { silentLogger } from "../../../src/lib/logger.js";
import type { UserRecord } from "../../../src/repositories/index.js";
import { safeReturnTo } from "../../../src/routes/sign-in.js";
import { fakeCatalogue } from "../catalogue-fixtures.js";
import { fakeContent } from "../content-fixtures.js";
import { noRedirects, startApp, testConfig, type RunningApp } from "../helpers.js";
import { noSearch } from "../search-fixtures.js";
import { fakeEditService } from "./edit-fixtures.js";

vi.setConfig({ testTimeout: 30_000 });

// The key pair is made when the tests run and thrown away after. The
// provider is a fake: oidc-provider.test.ts covers the real one.

const ISSUER = "hub-test";
const AUDIENCE = "hub.test";
const PROVIDER_URL = "https://sign-in.example/authorize";
const PENDING: PendingSignIn = {
  state: "the-state",
  nonce: "the-nonce",
  codeVerifier: "the-verifier",
};
const EDEN = { email: "eden.editor@example.com", name: "Eden Editor" };
const CREATED = new Date("2026-12-01T10:00:00Z");

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKey = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const publicKey = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
const verifier = createJwtVerifier({ publicKey, issuer: ISSUER, audience: AUDIENCE });

/** What the fake provider's finish gives next. */
let nextResult: SignInResult;
const finished: { query: URLSearchParams; pending: PendingSignIn }[] = [];

const provider: SignInProvider = {
  check: () => Promise.resolve(),
  start: () =>
    Promise.resolve({ url: new URL(`${PROVIDER_URL}?state=the-state`), pending: PENDING }),
  finish: (query, pending) => {
    finished.push({ query, pending });
    return Promise.resolve(nextResult);
  },
};

const eden: UserRecord = {
  id: 2,
  email: EDEN.email,
  displayName: EDEN.name,
  role: "editor",
  createdAt: CREATED,
  updatedAt: CREATED,
};

function app(withSignIn: boolean) {
  return createApp({
    config: testConfig,
    logger: silentLogger,
    catalogue: fakeCatalogue(),
    content: fakeContent(),
    redirects: noRedirects,
    search: noSearch,
    editing: {
      identity: createJwtIdentity({
        verifier,
        users: {
          getByEmail: (email) => Promise.resolve(email === eden.email ? eden : undefined),
          update: () => Promise.resolve({ record: eden, changedFields: [] }),
        },
      }),
      service: fakeEditService(),
      previewSigner: createPreviewSigner({ secret: "sign-in-route-test-secret-".padEnd(40, "x") }),
      ...(withSignIn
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

let running: RunningApp;
let withoutSignIn: RunningApp;

beforeAll(async () => {
  running = await startApp(app(true));
  withoutSignIn = await startApp(app(false));
});

afterAll(async () => {
  await running.close();
  await withoutSignIn.close();
});

beforeEach(() => {
  nextResult = { ok: true, person: EDEN };
  finished.length = 0;
});

function get(path: string, cookie?: string): Promise<Response> {
  return fetch(`${running.baseUrl}${path}`, {
    redirect: "manual",
    ...(cookie === undefined ? {} : { headers: { cookie } }),
  });
}

/** The name=value part of each Set-Cookie, by name. */
function cookies(response: Response): Map<string, { value: string; header: string }> {
  return new Map(
    response.headers.getSetCookie().map((header) => {
      const [pair = ""] = header.split(";");
      const at = pair.indexOf("=");
      return [pair.slice(0, at), { value: pair.slice(at + 1), header }];
    }),
  );
}

/** Starts a sign-in and gives the cookie that carries it to the callback. */
async function startSignIn(returnTo?: string): Promise<string> {
  const query = returnTo === undefined ? "" : `?${new URLSearchParams({ returnTo }).toString()}`;
  const response = await get(`/sign-in${query}`);
  const pending = cookies(response).get("SIGN_IN");
  if (pending === undefined) throw new Error("no SIGN_IN cookie");
  return `SIGN_IN=${pending.value}`;
}

async function signedInCookie(): Promise<string> {
  const response = await get("/sign-in/callback?code=c&state=the-state", await startSignIn());
  const token = cookies(response).get("HUB_SESSION");
  if (token === undefined) throw new Error("no HUB_SESSION cookie");
  return `HUB_SESSION=${token.value}`;
}

describe("starting to sign in", () => {
  it("sends the browser to the provider", async () => {
    const response = await get("/sign-in");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${PROVIDER_URL}?state=the-state`);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("keeps the sign-in in a short-lived cookie only the server can read", async () => {
    const header = cookies(await get("/sign-in")).get("SIGN_IN")?.header ?? "";
    expect(header).toMatch(/HttpOnly/);
    expect(header).toMatch(/SameSite=Lax/);
    expect(header).toMatch(/Path=\/sign-in/);
    expect(header).toMatch(/Max-Age=600/);
  });

  it("is page not found when sign-in isn't set", async () => {
    const response = await fetch(`${withoutSignIn.baseUrl}/sign-in`, { redirect: "manual" });
    expect(response.status).toBe(404);
  });
});

describe("coming back from the provider", () => {
  it("signs the person in and goes back to the page they asked for", async () => {
    const response = await get(
      "/sign-in/callback?code=the-code&state=the-state",
      await startSignIn("/edit/tools?page=2"),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/edit/tools?page=2");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const token = cookies(response).get("HUB_SESSION");
    expect(token?.header).toMatch(/HttpOnly/);
    expect(verifier.verify(token?.value ?? "")).toMatchObject({ ok: true, claims: EDEN });
  });

  it("gives the provider the callback's query and the sign-in it is for", async () => {
    await get("/sign-in/callback?code=the-code&state=the-state", await startSignIn());
    expect(finished).toHaveLength(1);
    expect(Object.fromEntries(finished[0]?.query ?? [])).toEqual({
      code: "the-code",
      state: "the-state",
    });
    expect(finished[0]?.pending).toEqual(PENDING);
  });

  it("can only be used once", async () => {
    const response = await get("/sign-in/callback?code=c&state=the-state", await startSignIn());
    expect(cookies(response).get("SIGN_IN")?.header).toMatch(/Expires=Thu, 01 Jan 1970/);
  });

  it("goes to the edit pages when there's nowhere safe to go back to", async () => {
    const response = await get(
      "/sign-in/callback?code=c&state=the-state",
      await startSignIn("//evil.example/edit"),
    );
    expect(response.headers.get("location")).toBe("/edit");
  });

  it("is refused when the provider refuses it", async () => {
    nextResult = { ok: false, reason: "domain" };
    const response = await get("/sign-in/callback?code=c&state=the-state", await startSignIn());

    expect(response.status).toBe(401);
    expect(cookies(response).has("HUB_SESSION")).toBe(false);
    const $ = cheerio.load(await response.text());
    expect($("a.govuk-button").text().trim()).toBe("Sign in");
  });

  it("offers to sign in again, coming back to the edit pages", async () => {
    nextResult = { ok: false, reason: "cancelled" };
    const response = await get(
      "/sign-in/callback?error=access_denied&state=the-state",
      await startSignIn(),
    );
    const $ = cheerio.load(await response.text());
    expect($("a.govuk-button").attr("href")).toBe("/sign-in?returnTo=%2Fedit");
  });

  it("is refused without a sign-in to match", async () => {
    const response = await get("/sign-in/callback?code=c&state=the-state");
    expect(response.status).toBe(401);
    expect(finished).toHaveLength(0);
  });

  it("is refused when the sign-in cookie has been changed", async () => {
    const response = await get("/sign-in/callback?code=c&state=the-state", "SIGN_IN=not-json");
    expect(response.status).toBe(401);
    expect(finished).toHaveLength(0);
  });
});

describe("a signed-in person", () => {
  it("can edit", async () => {
    const response = await get("/edit", await signedInCookie());
    expect(response.status).toBe(200);
  });

  it("can read the Hub", async () => {
    expect((await get("/", await signedInCookie())).status).toBe(200);
  });

  it("sees a button to sign out", async () => {
    const $ = cheerio.load(await (await get("/edit", await signedInCookie())).text());
    const form = $("form[action='/sign-out']");
    expect(form.attr("method")).toBe("post");
    expect(form.find("button").text().trim()).toBe("Sign out");
  });

  it("is signed out by the sign-out button", async () => {
    const response = await fetch(`${running.baseUrl}/sign-out`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie: await signedInCookie() },
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/sign-out");
    expect(cookies(response).get("HUB_SESSION")?.header).toMatch(/Expires=Thu, 01 Jan 1970/);
  });

  it("is told they have signed out, and can sign in again", async () => {
    const response = await get("/sign-out");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const $ = cheerio.load(await response.text());
    expect($("h1").text().trim()).toBe("You have signed out");
    expect($("a.govuk-button").attr("href")).toBe("/sign-in");
  });

  it("without an editor role can sign out from the permission page", async () => {
    nextResult = { ok: true, person: { email: "vera.viewer@example.com", name: "Vera Viewer" } };
    const response = await get("/edit", await signedInCookie());
    expect(response.status).toBe(403);
    const $ = cheerio.load(await response.text());
    const form = $("form[action='/sign-out']");
    expect(form.attr("method")).toBe("post");
    expect(form.find("button").text().trim()).toBe("Sign out");
  });

  it("can't be signed out by another site", async () => {
    const response = await fetch(`${running.baseUrl}/sign-out`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie: await signedInCookie(), "sec-fetch-site": "cross-site" },
    });
    expect(response.status).toBe(403);
    expect(cookies(response).has("HUB_SESSION")).toBe(false);
  });
});

describe("someone who isn't signed in", () => {
  it.each([
    ["/", "/sign-in?returnTo=%2F"],
    ["/search?q=tools", "/sign-in?returnTo=%2Fsearch%3Fq%3Dtools"],
    ["/edit/tools", "/sign-in?returnTo=%2Fedit%2Ftools"],
  ])("is sent to sign in from %s, and back after", async (path, signIn) => {
    const response = await get(path);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(signIn);
  });

  it.each(["/health", "/assets/govuk-frontend.min.css"])("can get %s", async (path) => {
    expect((await get(path)).status).toBe(200);
  });

  it("is offered to sign in and come back to the edit pages after sending a form", async () => {
    const response = await fetch(`${running.baseUrl}/edit/vendors/new`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "name=x",
    });
    expect(response.status).toBe(401);
    const $ = cheerio.load(await response.text());
    expect($("a.govuk-button").attr("href")).toBe("/sign-in?returnTo=%2Fedit");
  });

  it("is sent to the home page when the app doesn't sign people in", async () => {
    const response = await fetch(`${withoutSignIn.baseUrl}/edit`);
    expect(response.status).toBe(401);
    const $ = cheerio.load(await response.text());
    expect($("a.govuk-button")).toHaveLength(0);
    expect($("main a.govuk-link").attr("href")).toBe("/");
  });
});

describe("where to go back to after signing in", () => {
  it.each([
    ["/edit/tools", "/edit/tools"],
    ["/admin/members?saved=1", "/admin/members?saved=1"],
    ["/edit/../admin", "/admin"],
  ])("keeps a path on the Hub: %s", (value, expected) => {
    expect(safeReturnTo(value)).toBe(expected);
  });

  it.each([
    undefined,
    "",
    "edit",
    "https://evil.example/edit",
    "//evil.example",
    "/\\evil.example",
    "/edit\n/x",
    "/..//evil.example",
    "/.//evil.example",
    "/a/%2e%2e//evil.example",
    "/sign-in",
    "/sign-in/callback?error=access_denied",
    `/${"a".repeat(3000)}`,
  ])("refuses anything that could leave the Hub: %s", (value) => {
    expect(safeReturnTo(value)).toBe("/edit");
  });
});
