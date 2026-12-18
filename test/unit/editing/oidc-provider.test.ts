import { generateKeyPairSync } from "node:crypto";
import { SignJWT } from "jose";
import { OAuth2Server, type MutableResponse, type MutableToken } from "oauth2-mock-server";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  createOidcProvider,
  type OidcProviderOptions,
} from "../../../src/editing/sign-in/oidc-provider.js";
import type {
  PendingSignIn,
  SignInProvider,
  SignInResult,
} from "../../../src/editing/sign-in/sign-in-provider.js";

// A local OIDC server stands in for Google. Its keys are made when the tests
// run and thrown away after. Every person and domain here is invented.

const CLIENT_ID = "hub-client";
const REDIRECT_URI = "http://127.0.0.1:3999/sign-in/callback";
const DOMAINS = ["new.example.gov.uk", "old.example.gov.uk"];

const server = new OAuth2Server();
let issuer: string;

/** Claims a person signed in with Google at an allowed domain would have. */
const EDEN = {
  email: "eden.editor@new.example.gov.uk",
  email_verified: true,
  hd: "new.example.gov.uk",
  name: "Eden Editor",
};

beforeAll(async () => {
  await server.issuer.keys.generate("RS256");
  await server.start(0, "127.0.0.1");
  issuer = server.issuer.url ?? "";
});

afterAll(async () => {
  await server.stop();
});

afterEach(() => {
  server.service.removeAllListeners();
});

function provider(overrides: Partial<OidcProviderOptions> = {}): SignInProvider {
  return createOidcProvider({
    issuer,
    clientId: CLIENT_ID,
    clientSecret: "an-invented-client-secret",
    redirectUri: REDIRECT_URI,
    allowedDomains: DOMAINS,
    domainClaim: "hd",
    ...overrides,
  });
}

/** The ID token the mock server makes gets these claims. */
function idTokenClaims(claims: Record<string, unknown>): void {
  server.service.on("beforeTokenSigning", (token: MutableToken) => {
    Object.assign(token.payload, claims);
  });
}

/** Goes to the sign-in address, as the browser would, and gives the callback's query. */
async function callbackQuery(url: URL): Promise<URLSearchParams> {
  const response = await fetch(url, { redirect: "manual" });
  const location = response.headers.get("location");
  if (location === null) throw new Error("the mock server did not redirect");
  return new URL(location).searchParams;
}

async function signIn(
  sut: SignInProvider = provider(),
  change: (pending: PendingSignIn, query: URLSearchParams) => PendingSignIn = (pending) => pending,
): Promise<SignInResult> {
  const { url, pending } = await sut.start();
  const query = await callbackQuery(url);
  return sut.finish(query, change(pending, query));
}

describe("checking the provider's settings", () => {
  it("passes for a provider that is set up", async () => {
    await expect(provider().check()).resolves.toBeUndefined();
  });

  it("fails for an issuer that isn't the provider's", async () => {
    await expect(provider({ issuer: `${issuer}/other` }).check()).rejects.toThrow();
  });
});

describe("starting a sign-in", () => {
  it("asks for a code with PKCE, state and nonce", async () => {
    const { url, pending } = await provider().start();

    expect(url.origin).toBe(new URL(issuer).origin);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: "code",
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      scope: "openid email profile",
      state: pending.state,
      nonce: pending.nonce,
      code_challenge_method: "S256",
    });
    expect(url.searchParams.get("code_challenge")).not.toBe(pending.codeVerifier);
  });

  it("is different every time", async () => {
    const sut = provider();
    const first = await sut.start();
    const second = await sut.start();
    expect(second.pending.state).not.toBe(first.pending.state);
    expect(second.pending.nonce).not.toBe(first.pending.nonce);
    expect(second.pending.codeVerifier).not.toBe(first.pending.codeVerifier);
  });

  it("hints at the domain when there is only one", async () => {
    const { url } = await provider({ allowedDomains: ["new.example.gov.uk"] }).start();
    expect(url.searchParams.get("hd")).toBe("new.example.gov.uk");
  });

  it("gives no hint when there are several domains", async () => {
    const { url } = await provider().start();
    expect(url.searchParams.has("hd")).toBe(false);
  });

  it("fails when the discovery document is for another issuer", async () => {
    server.service.on("beforeWellKnownOpenIdConfiguration", (response: MutableResponse) => {
      (response.body as Record<string, unknown>).issuer = "https://someone-else.example";
    });
    await expect(provider().start()).rejects.toThrow("different issuer");
  });
});

describe("a sign-in that works", () => {
  it("gives the person's email and name", async () => {
    idTokenClaims(EDEN);
    expect(await signIn()).toEqual({
      ok: true,
      person: { email: EDEN.email, name: EDEN.name },
    });
  });

  it("works for the other allowed domain", async () => {
    idTokenClaims({ ...EDEN, email: "eden@old.example.gov.uk", hd: "old.example.gov.uk" });
    expect(await signIn()).toMatchObject({
      ok: true,
      person: { email: "eden@old.example.gov.uk" },
    });
  });

  it("gives only the email when there is no name", async () => {
    idTokenClaims({ ...EDEN, name: undefined });
    expect(await signIn()).toEqual({ ok: true, person: { email: EDEN.email } });
  });
});

describe("a sign-in that is refused", () => {
  it("was cancelled at the provider", async () => {
    const sut = provider();
    const { pending } = await sut.start();
    const query = new URLSearchParams({ error: "access_denied", state: pending.state });
    expect(await sut.finish(query, pending)).toEqual({ ok: false, reason: "cancelled" });
  });

  it("comes back with a different state", async () => {
    idTokenClaims(EDEN);
    const result = await signIn(provider(), (pending) => ({ ...pending, state: "another" }));
    expect(result).toEqual({ ok: false, reason: "state" });
  });

  it("comes back with the state twice", async () => {
    const sut = provider();
    const { url, pending } = await sut.start();
    const query = await callbackQuery(url);
    query.append("state", pending.state);
    expect(await sut.finish(query, pending)).toEqual({ ok: false, reason: "state" });
  });

  it("comes back with no code", async () => {
    const sut = provider();
    const { pending } = await sut.start();
    const query = new URLSearchParams({ state: pending.state });
    expect(await sut.finish(query, pending)).toEqual({ ok: false, reason: "code" });
  });

  it("has a token for a different sign-in", async () => {
    idTokenClaims(EDEN);
    const result = await signIn(provider(), (pending) => ({ ...pending, nonce: "another" }));
    expect(result).toEqual({ ok: false, reason: "nonce" });
  });

  it("can't swap the code", async () => {
    server.service.on("beforeResponse", (response: MutableResponse) => {
      response.statusCode = 400;
      response.body = { error: "invalid_grant" };
    });
    expect(await signIn()).toEqual({ ok: false, reason: "exchange" });
  });

  it("has a token signed by another key", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const forged = await new SignJWT(EDEN)
      .setProtectedHeader({ alg: "RS256", kid: server.issuer.keys.get()?.kid ?? "" })
      .setIssuer(issuer)
      .setAudience(CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);
    server.service.on("beforeResponse", (response: MutableResponse) => {
      response.body = { ...(response.body as object), id_token: forged };
    });
    expect(await signIn()).toEqual({ ok: false, reason: "token" });
  });

  it("has a token for another app", async () => {
    idTokenClaims({ ...EDEN, aud: "another-client" });
    expect(await signIn()).toEqual({ ok: false, reason: "token" });
  });

  it("has a token from another issuer", async () => {
    idTokenClaims({ ...EDEN, iss: "https://someone-else.example" });
    expect(await signIn()).toEqual({ ok: false, reason: "token" });
  });

  it("has a token that has expired", async () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    idTokenClaims({ ...EDEN, iat: past - 3600, exp: past });
    expect(await signIn()).toEqual({ ok: false, reason: "token" });
  });

  it("has a token given to another app", async () => {
    idTokenClaims({ ...EDEN, aud: [CLIENT_ID, "another-client"], azp: "another-client" });
    expect(await signIn()).toEqual({ ok: false, reason: "token" });
  });

  it("has a token for several apps that doesn't say which it was given to", async () => {
    idTokenClaims({ ...EDEN, aud: [CLIENT_ID, "another-client"] });
    expect(await signIn()).toEqual({ ok: false, reason: "token" });
  });

  it.each(["HS256", "none"])("has a token that uses %s", async (alg) => {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const claims = { ...EDEN, iss: issuer, aud: CLIENT_ID, iat: now, exp: now + 3600 };
    const forged = `${encode({ alg })}.${encode(claims)}.${alg === "none" ? "" : "c2ln"}`;
    server.service.on("beforeResponse", (response: MutableResponse) => {
      response.body = { ...(response.body as object), id_token: forged };
    });
    expect(await signIn()).toEqual({ ok: false, reason: "token" });
  });

  it("has an email that isn't verified", async () => {
    idTokenClaims({ ...EDEN, email_verified: false });
    expect(await signIn()).toEqual({ ok: false, reason: "email" });
  });

  it("has no email", async () => {
    idTokenClaims({ ...EDEN, email: undefined });
    expect(await signIn()).toEqual({ ok: false, reason: "email" });
  });

  it("has an email at another domain", async () => {
    idTokenClaims({ ...EDEN, email: "someone@gmail.example", hd: undefined });
    expect(await signIn()).toEqual({ ok: false, reason: "domain" });
  });

  it("has an email at a domain that only ends with an allowed one", async () => {
    idTokenClaims({ ...EDEN, email: "someone@evil-new.example.gov.uk.example" });
    expect(await signIn()).toEqual({ ok: false, reason: "domain" });
  });

  it("is a personal account made with a work email address", async () => {
    idTokenClaims({ ...EDEN, hd: undefined });
    expect(await signIn()).toEqual({ ok: false, reason: "domain" });
  });

  it("is an account another organisation manages", async () => {
    idTokenClaims({ ...EDEN, hd: "another.example" });
    expect(await signIn()).toEqual({ ok: false, reason: "domain" });
  });
});
