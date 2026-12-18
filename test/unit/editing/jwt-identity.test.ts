import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  cookieValue,
  createJwtIdentity,
  EDITOR_SIGN_IN_SECONDS,
  SESSION_COOKIE,
} from "../../../src/editing/jwt-identity.js";
import { signToken } from "../../../src/editing/jwt-signer.js";
import { createJwtVerifier, type JwtVerifier } from "../../../src/editing/jwt-verifier.js";
import type { UserRecord, UserRepository } from "../../../src/repositories/index.js";

// Keys are made when the tests run and thrown away after.

const ISSUER = "test-issuer";
const AUDIENCE = "hub.test";

let privateKey: KeyObject;
let verifier: JwtVerifier;

beforeAll(() => {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  privateKey = pair.privateKey;
  verifier = createJwtVerifier({
    publicKey: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
    issuer: ISSUER,
    audience: AUDIENCE,
  });
});

function token(claims: Readonly<Record<string, unknown>> = {}): string {
  const now = Math.floor(Date.now() / 1000);
  return signToken(
    {
      email: "eden.editor@example.com",
      name: "Eden Editor",
      iss: ISSUER,
      aud: AUDIENCE,
      iat: now,
      auth_time: now,
      exp: now + 3600,
      ...claims,
    },
    privateKey,
  );
}

function user(overrides: Partial<UserRecord> = {}): UserRecord {
  return {
    id: 7,
    email: "eden.editor@example.com",
    displayName: "Eden Editor",
    role: "editor",
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  };
}

function fakeUsers(found: UserRecord | undefined) {
  const getByEmail = vi.fn(() => Promise.resolve(found));
  const update = vi.fn(() => Promise.resolve({ record: found ?? user(), changedFields: [] }));
  const users = { getByEmail, update } as unknown as Pick<UserRepository, "getByEmail" | "update">;
  return { users, getByEmail, update };
}

function request(cookie?: string) {
  return { headers: cookie === undefined ? {} : { cookie } };
}

describe("identifying an editor from the token cookie", () => {
  it("gives a verified actor with the role from users", async () => {
    const { users } = fakeUsers(user({ role: "admin" }));
    const identity = await createJwtIdentity({ verifier, users }).identify(
      request(`${SESSION_COOKIE}=${token()}`),
    );

    expect(identity).toEqual({
      actor: { email: "eden.editor@example.com", name: "Eden Editor" },
      verified: true,
      role: "admin",
    });
  });

  it("finds the person whatever the case of the email in the token", async () => {
    const { users, getByEmail } = fakeUsers(user());
    await createJwtIdentity({ verifier, users }).identify(
      request(`${SESSION_COOKIE}=${token({ email: "Eden.Editor@Example.com" })}`),
    );

    expect(getByEmail).toHaveBeenCalledWith("eden.editor@example.com");
  });

  it("makes someone with no row a viewer", async () => {
    const { users } = fakeUsers(undefined);
    const identity = await createJwtIdentity({ verifier, users }).identify(
      request(`${SESSION_COOKIE}=${token()}`),
    );

    expect(identity?.role).toBe("viewer");
    expect(identity?.verified).toBe(true);
  });

  it("does not identify a request with no cookie", async () => {
    const { users, getByEmail } = fakeUsers(user());
    expect(await createJwtIdentity({ verifier, users }).identify(request())).toBeUndefined();
    expect(getByEmail).not.toHaveBeenCalled();
  });

  it("does not identify a token that fails its checks, and never looks it up", async () => {
    const { users, getByEmail } = fakeUsers(user());
    const expired = token({ exp: Math.floor(Date.now() / 1000) - 3600 });

    expect(
      await createJwtIdentity({ verifier, users }).identify(
        request(`${SESSION_COOKIE}=${expired}`),
      ),
    ).toBeUndefined();
    expect(getByEmail).not.toHaveBeenCalled();
  });

  it("does not identify a token whose email is a system actor", async () => {
    const { users } = fakeUsers(user());
    const identity = await createJwtIdentity({ verifier, users }).identify(
      request(`${SESSION_COOKIE}=${token({ email: "system:data_migration" })}`),
    );

    expect(identity).toBeUndefined();
  });

  it("updates the stored name when the token's name differs, with an audit entry", async () => {
    const { users, update } = fakeUsers(user({ displayName: "Old Name" }));
    await createJwtIdentity({ verifier, users }).identify(request(`${SESSION_COOKIE}=${token()}`));

    expect(update).toHaveBeenCalledWith(
      7,
      { displayName: "Eden Editor" },
      { email: "eden.editor@example.com", name: "Eden Editor" },
      { changeSummary: "Name updated from sign-in" },
    );
  });

  it("records the request's ID on the name update, for tracing it in the logs", async () => {
    const { users, update } = fakeUsers(user({ displayName: "Old Name" }));
    await createJwtIdentity({ verifier, users }).identify(
      request(`${SESSION_COOKIE}=${token()}`),
      "request-123",
    );

    expect(update).toHaveBeenCalledWith(
      7,
      { displayName: "Eden Editor" },
      { email: "eden.editor@example.com", name: "Eden Editor", requestId: "request-123" },
      { changeSummary: "Name updated from sign-in" },
    );
  });

  it("leaves the stored name alone when it matches", async () => {
    const { users, update } = fakeUsers(user());
    await createJwtIdentity({ verifier, users }).identify(request(`${SESSION_COOKIE}=${token()}`));

    expect(update).not.toHaveBeenCalled();
  });

  it("uses the stored name when the token has none", async () => {
    const { users, update } = fakeUsers(user({ displayName: "Stored Name" }));
    // JSON drops an undefined claim, so the token has no name.
    const signed = token({ name: undefined });
    const identity = await createJwtIdentity({ verifier, users }).identify(
      request(`${SESSION_COOKIE}=${signed}`),
    );

    expect(identity?.actor.name).toBe("Stored Name");
    expect(update).not.toHaveBeenCalled();
  });
});

describe("how long since signing in", () => {
  const nowSeconds = () => Math.floor(Date.now() / 1000);

  async function identifyAs(role: UserRecord["role"] | undefined, claims: Record<string, unknown>) {
    const { users } = fakeUsers(role === undefined ? undefined : user({ role }));
    return createJwtIdentity({ verifier, users }).identify(
      request(`${SESSION_COOKIE}=${token(claims)}`),
    );
  }

  it.each(["editor", "admin"] as const)(
    "lets an %s in just before they must sign in again",
    async (role) => {
      const identity = await identifyAs(role, {
        auth_time: nowSeconds() - EDITOR_SIGN_IN_SECONDS + 60,
      });
      expect(identity?.role).toBe(role);
    },
  );

  it.each(["editor", "admin"] as const)(
    "makes an %s sign in again after the limit",
    async (role) => {
      const identity = await identifyAs(role, {
        auth_time: nowSeconds() - EDITOR_SIGN_IN_SECONDS - 60,
      });
      expect(identity).toBeUndefined();
    },
  );

  it("makes an editor whose token has no sign-in time sign in again", async () => {
    expect(await identifyAs("editor", { auth_time: undefined })).toBeUndefined();
  });

  it.each([["viewer" as const], [undefined]])(
    "lets a reader (%s) in for the whole session",
    async (role) => {
      const identity = await identifyAs(role, { auth_time: nowSeconds() - 7 * 60 * 60 });
      expect(identity?.role).toBe("viewer");
    },
  );
});

describe("reading one cookie", () => {
  it("finds the cookie among others", () => {
    expect(cookieValue("a=1; HUB_SESSION=abc.def.ghi; b=2", "HUB_SESSION")).toBe("abc.def.ghi");
  });

  it("ignores a cookie whose name only starts the same", () => {
    expect(cookieValue("HUB_SESSIONX=abc", "HUB_SESSION")).toBeUndefined();
  });

  it("treats a cookie sent twice as missing", () => {
    expect(cookieValue("HUB_SESSION=one; HUB_SESSION=two", "HUB_SESSION")).toBeUndefined();
  });

  it("treats an empty cookie as missing", () => {
    expect(cookieValue("HUB_SESSION=", "HUB_SESSION")).toBeUndefined();
    expect(cookieValue(undefined, "HUB_SESSION")).toBeUndefined();
  });
});
