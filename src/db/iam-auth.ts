import type { Config } from "../config.js";
import type { ConnectOptions } from "./client.js";
import { Signer } from "@aws-sdk/rds-signer";

/** What the signer needs to make a login token. */
export interface TokenRequest {
  readonly hostname: string;
  readonly port: number;
  readonly username: string;
  readonly region: string;
}

/** Makes a login token for the database. A token lasts 15 minutes. */
export type TokenMaker = (request: TokenRequest) => Promise<string>;

/** Asks AWS, as the task's role, for a token to log in to the database as the user. */
const signWithAws: TokenMaker = (request) => {
  const signer = new Signer(request);
  return signer.getAuthToken();
};

/**
 * The connection options for how the config says to log in. For "password"
 * they are the options as given. For "iam", every new connection asks for a
 * fresh token, so a connection opened later never uses an expired one. A
 * connection that is already open stays open after its token expires.
 */
export function withDatabaseAuth(
  config: Pick<Config, "databaseUrl" | "databaseAuth">,
  options: ConnectOptions = {},
  makeToken: TokenMaker = signWithAws,
): ConnectOptions {
  if (config.databaseAuth.kind === "password") return options;

  const { region } = config.databaseAuth;
  const url = new URL(config.databaseUrl);
  const request: TokenRequest = {
    hostname: url.hostname,
    port: url.port === "" ? 5432 : Number(url.port),
    username: decodeURIComponent(url.username),
    region,
  };
  return { ...options, getPassword: () => makeToken(request) };
}
