import { describe, expect, it, vi } from "vitest";
import { withDatabaseAuth, type TokenMaker } from "../../src/db/iam-auth.js";

const iamConfig = {
  databaseUrl:
    "postgres://hub_app@hub.example.eu-west-2.rds.amazonaws.com:5433/hub?sslmode=verify-full",
  databaseAuth: { kind: "iam", region: "eu-west-2" },
} as const;

describe("withDatabaseAuth", () => {
  it("leaves the options alone when the database uses a password", () => {
    const options = { connectionTimeoutMs: 5000 };

    expect(
      withDatabaseAuth(
        { databaseUrl: "postgres://u:p@localhost/hub", databaseAuth: { kind: "password" } },
        options,
      ),
    ).toBe(options);
  });

  it("asks for a token for the user, host, port and region in the config", async () => {
    const makeToken = vi.fn<TokenMaker>().mockResolvedValue("token-1");

    const options = withDatabaseAuth(iamConfig, {}, makeToken);
    const password = await options.getPassword?.();

    expect(password).toBe("token-1");
    expect(makeToken).toHaveBeenCalledWith({
      hostname: "hub.example.eu-west-2.rds.amazonaws.com",
      port: 5433,
      username: "hub_app",
      region: "eu-west-2",
    });
  });

  it("asks again each time, so a new connection never gets an expired token", async () => {
    const makeToken = vi
      .fn<TokenMaker>()
      .mockResolvedValueOnce("first")
      .mockResolvedValueOnce("second");

    const options = withDatabaseAuth(iamConfig, {}, makeToken);

    expect(await options.getPassword?.()).toBe("first");
    expect(await options.getPassword?.()).toBe("second");
  });

  it("keeps the other options", () => {
    const options = withDatabaseAuth(iamConfig, { statementTimeoutMs: 1000 }, vi.fn());

    expect(options.statementTimeoutMs).toBe(1000);
  });

  it("uses the usual port when the address has none", async () => {
    const makeToken = vi.fn<TokenMaker>().mockResolvedValue("token");

    await withDatabaseAuth(
      { ...iamConfig, databaseUrl: "postgres://hub_app@hub.example/hub" },
      {},
      makeToken,
    ).getPassword?.();

    expect(makeToken).toHaveBeenCalledWith(expect.objectContaining({ port: 5432 }));
  });
});
