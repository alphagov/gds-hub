// What the sign-in routes need from the service that people sign in with.
// Google is the only one now (src/editing/sign-in/oidc-provider.ts). Another
// OIDC provider, such as Entra, is a change to its settings. A provider that
// isn't OIDC is a new implementation of this interface, and the routes,
// session, roles and audit don't change.

/** The values one sign-in must come back with. Kept by the browser until the callback. */
export interface PendingSignIn {
  readonly state: string;
  readonly nonce: string;
  readonly codeVerifier: string;
}

/** Where to send the browser to sign in, and what the callback must match. */
export interface SignInStart {
  readonly url: URL;
  readonly pending: PendingSignIn;
}

/** The person the provider has checked. */
export interface SignedInPerson {
  readonly email: string;
  readonly name?: string;
}

/** Why a sign-in failed. Safe to log: it never includes anything the provider sent. */
export type SignInRefusal =
  "cancelled" | "state" | "code" | "exchange" | "token" | "nonce" | "email" | "domain";

export type SignInResult =
  | { readonly ok: true; readonly person: SignedInPerson }
  | { readonly ok: false; readonly reason: SignInRefusal };

export interface SignInProvider {
  /**
   * Checks the provider's settings, for example by reading its discovery
   * document. Throws, with a message that never includes a secret, if they
   * are wrong or the provider can't be reached.
   */
  check(): Promise<void>;
  /** Makes a new sign-in. */
  start(): Promise<SignInStart>;
  /**
   * Checks the callback's query against the sign-in it is for. Never
   * returns a person unless every check passes. Throws only when the
   * provider can't be reached.
   */
  finish(query: URLSearchParams, pending: PendingSignIn): Promise<SignInResult>;
}
