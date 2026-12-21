// A mock OIDC server standing in for Google, for the signed-in-*.spec.ts
// tests and for trying sign-in locally (npm run dev:mock-sign-in). Its key is
// made when it starts and is never written down.
//
// It signs in anyone who asks, with no password, with the claims Google gives
// an account GDS manages. By default that is the seed's editor; set
// MOCK_SIGN_IN_EMAIL and MOCK_SIGN_IN_NAME to sign in as someone else.

import { OAuth2Server, type MutableToken } from "oauth2-mock-server";
import { SEED_PEOPLE } from "./tokens.js";

if (process.env.NODE_ENV === "production") {
  throw new Error("The mock sign-in server never runs with NODE_ENV=production.");
}

const port = Number(process.env.PORT ?? 9400);
if (!Number.isInteger(port)) throw new Error("PORT must be a number");
const email = process.env.MOCK_SIGN_IN_EMAIL ?? SEED_PEOPLE.editor.email;
const name = process.env.MOCK_SIGN_IN_NAME ?? SEED_PEOPLE.editor.name;

const server = new OAuth2Server();
await server.issuer.keys.generate("RS256");
server.issuer.url = `http://localhost:${String(port)}`;
server.service.on("beforeTokenSigning", (token: MutableToken) => {
  Object.assign(token.payload, {
    email,
    email_verified: true,
    name,
    hd: email.slice(email.lastIndexOf("@") + 1),
  });
});
// Only on this machine.
await server.start(port, "localhost");
process.stderr.write(`Mock sign-in server at ${server.issuer.url}, signing in as ${email}\n`);
