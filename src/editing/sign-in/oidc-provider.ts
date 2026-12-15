import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { CLOCK_TOLERANCE_SECONDS } from "../jwt-verifier.js";
import type {
  PendingSignIn,
  SignInProvider,
  SignInResult,
  SignInStart,
  SignInRefusal,
} from "./sign-in-provider.js";

// Sign-in with an OpenID Connect provider (Google), using the authorization
// code flow with PKCE, state and nonce. jose checks the ID token's
// signature against the provider's published keys, and its iss, aud, exp and
// iat. This file checks the nonce, the email and the domain.

const SCOPE = "openid email profile";
const REQUEST_TIMEOUT_MS = 10_000;
/** Google's ID tokens may give the issuer without the scheme. */
const GOOGLE_ISSUER = "https://accounts.google.com";

export interface OidcProviderOptions {
  /** The provider's issuer, such as https://accounts.google.com. */
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** The Hub's callback address, registered with the provider. */
  readonly redirectUri: string;
  /** Lower case. The email's domain must be one of these. */
  readonly allowedDomains: readonly string[];
  /**
   * A claim that must also hold one of the allowed domains, such as Google's
   * `hd`. It is only set for an account the organisation manages, so a
   * personal account made with a work email address can't sign in.
   */
  readonly domainClaim?: string;
}

interface Discovery {
  readonly authorizationEndpoint: URL;
  readonly tokenEndpoint: URL;
  readonly jwks: ReturnType<typeof createRemoteJWKSet>;
}

function random(): string {
  return randomBytes(32).toString("base64url");
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** The only value of a query parameter, or undefined if it is missing or repeated. */
function single(query: URLSearchParams, name: string): string | undefined {
  const values = query.getAll(name);
  return values.length === 1 ? values[0] : undefined;
}

function domainOf(email: string): string {
  return email.slice(email.lastIndexOf("@") + 1).toLowerCase();
}

export function createOidcProvider(options: OidcProviderOptions): SignInProvider {
  const issuers =
    options.issuer === GOOGLE_ISSUER ? [GOOGLE_ISSUER, "accounts.google.com"] : [options.issuer];
  let discovery: Promise<Discovery> | undefined;

  /** The provider's endpoints, read once. A failure is tried again on the next sign-in. */
  function discover(): Promise<Discovery> {
    discovery ??= readDiscovery(options.issuer).catch((error: unknown) => {
      discovery = undefined;
      throw error;
    });
    return discovery;
  }

  function refuse(reason: SignInRefusal): SignInResult {
    return { ok: false, reason };
  }

  /** The ID token from the token endpoint, or undefined if the provider refused the code. */
  async function exchange(
    code: string,
    pending: PendingSignIn,
    endpoint: URL,
  ): Promise<string | undefined> {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: options.redirectUri,
        client_id: options.clientId,
        client_secret: options.clientSecret,
        code_verifier: pending.codeVerifier,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    const body: unknown = await response.json().catch(() => undefined);
    const idToken =
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>).id_token
        : undefined;
    return typeof idToken === "string" ? idToken : undefined;
  }

  return {
    async check(): Promise<void> {
      await discover();
    },

    async start(): Promise<SignInStart> {
      const { authorizationEndpoint } = await discover();
      const pending: PendingSignIn = { state: random(), nonce: random(), codeVerifier: random() };
      const url = new URL(authorizationEndpoint);
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: options.clientId,
        redirect_uri: options.redirectUri,
        scope: SCOPE,
        state: pending.state,
        nonce: pending.nonce,
        code_challenge: createHash("sha256").update(pending.codeVerifier).digest("base64url"),
        code_challenge_method: "S256",
        // Google's hint for which organisation's accounts to offer. With more
        // than one domain it can't be given; the domain is checked either way.
        ...(options.allowedDomains.length === 1 ? { hd: options.allowedDomains[0] } : {}),
      }).toString();
      return { url, pending };
    },

    async finish(query, pending): Promise<SignInResult> {
      if (query.has("error")) return refuse("cancelled");
      const state = single(query, "state");
      if (state === undefined || !same(state, pending.state)) return refuse("state");
      const code = single(query, "code");
      if (code === undefined || code === "") return refuse("code");

      const { tokenEndpoint, jwks } = await discover();
      const idToken = await exchange(code, pending, tokenEndpoint);
      if (idToken === undefined) return refuse("exchange");

      let payload: JWTPayload;
      try {
        ({ payload } = await jwtVerify(idToken, jwks, {
          issuer: issuers,
          audience: options.clientId,
          algorithms: ["RS256"],
          clockTolerance: CLOCK_TOLERANCE_SECONDS,
          requiredClaims: ["exp", "iat"],
        }));
      } catch {
        return refuse("token");
      }
      // A token for several audiences must say it was given to the Hub.
      const audiences = Array.isArray(payload.aud) ? payload.aud.length : 1;
      if (audiences > 1 && payload.azp === undefined) return refuse("token");
      if (payload.azp !== undefined && payload.azp !== options.clientId) return refuse("token");
      if (typeof payload.nonce !== "string" || !same(payload.nonce, pending.nonce)) {
        return refuse("nonce");
      }

      const { email, email_verified: emailVerified, name } = payload;
      if (typeof email !== "string" || !email.includes("@") || emailVerified !== true) {
        return refuse("email");
      }
      if (!options.allowedDomains.includes(domainOf(email))) return refuse("domain");
      if (options.domainClaim !== undefined) {
        const claimed = payload[options.domainClaim];
        if (
          typeof claimed !== "string" ||
          !options.allowedDomains.includes(claimed.toLowerCase())
        ) {
          return refuse("domain");
        }
      }
      return { ok: true, person: typeof name === "string" ? { email, name } : { email } };
    },
  };
}

/** Reads the provider's discovery document and checks it is for this issuer. */
async function readDiscovery(issuer: string): Promise<Discovery> {
  const response = await fetch(
    new URL(".well-known/openid-configuration", `${issuer.replace(/\/$/, "")}/`),
    {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  );
  if (!response.ok) throw new Error(`OIDC discovery failed with status ${String(response.status)}`);
  const document = (await response.json()) as Record<string, unknown>;
  if (document.issuer !== issuer) throw new Error("OIDC discovery is for a different issuer");

  const { protocol } = new URL(issuer);
  const endpoint = (name: string): URL => {
    const value = document[name];
    if (typeof value !== "string") throw new Error(`OIDC discovery has no ${name}`);
    const url = new URL(value);
    // Never a weaker scheme than the issuer's own.
    if (url.protocol !== protocol) throw new Error(`OIDC discovery ${name} has the wrong scheme`);
    return url;
  };
  return {
    authorizationEndpoint: endpoint("authorization_endpoint"),
    tokenEndpoint: endpoint("token_endpoint"),
    jwks: createRemoteJWKSet(endpoint("jwks_uri"), { timeoutDuration: REQUEST_TIMEOUT_MS }),
  };
}
