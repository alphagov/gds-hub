import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTestModeIdentity,
  TEST_MODE_ACTOR_EMAIL,
  TEST_MODE_WARNING,
} from "../../../src/editing/test-mode.js";
import {
  hasRole,
  requireRole,
  type EditorIdentityProvider,
} from "../../../src/editing/editor-identity.js";
import { HttpError, NoPermissionError } from "../../../src/lib/http-error.js";
import type { UserRole } from "../../../src/repositories/index.js";
import { assertValidActor, systemActor } from "../../../src/services/audit/actor.js";
import { startApp, type RunningApp } from "../helpers.js";

const NO_HEADERS = { headers: {} };

describe("test mode identity", () => {
  it("is not verified, and records a fixed system actor", async () => {
    const identity = await createTestModeIdentity().identify(NO_HEADERS);

    expect(identity?.verified).toBe(false);
    expect(identity?.actor.email).toBe(TEST_MODE_ACTOR_EMAIL);
    expect(TEST_MODE_ACTOR_EMAIL).toBe("system:unauthenticated_test_mode");
  });

  it("gives an actor the audit log accepts", async () => {
    const identity = await createTestModeIdentity().identify(NO_HEADERS);

    expect(() => {
      if (identity) assertValidActor(identity.actor);
    }).not.toThrow();
  });

  it("is an editor, never an admin", async () => {
    const identity = await createTestModeIdentity().identify(NO_HEADERS);

    expect(identity?.role).toBe("editor");
  });

  it("says plainly that nobody is signed in", () => {
    expect(TEST_MODE_WARNING).toMatch(/test mode/i);
    expect(TEST_MODE_WARNING).toMatch(/not signed in/i);
  });
});

describe("hasRole", () => {
  it.each<[UserRole, UserRole, boolean]>([
    ["viewer", "editor", false],
    ["editor", "editor", true],
    ["admin", "editor", true],
    ["editor", "admin", false],
    ["admin", "admin", true],
    ["viewer", "viewer", true],
  ])("a %s meets a minimum of %s: %s", (role, minimum, expected) => {
    expect(hasRole(role, minimum)).toBe(expected);
  });

  it("refuses a role it doesn't know", () => {
    expect(hasRole("owner", "viewer")).toBe(false);
    expect(hasRole(undefined, "viewer")).toBe(false);
  });
});

describe("requireRole", () => {
  let running: RunningApp | undefined;

  afterEach(async () => {
    await running?.close();
    running = undefined;
  });

  /** Makes one real request through requireRole and reports what the route and error handler saw. */
  async function request(provider: EditorIdentityProvider, minimum: UserRole = "editor") {
    const seen: { editor: unknown; error: unknown; reached: boolean } = {
      editor: undefined,
      error: undefined,
      reached: false,
    };
    const app = express();
    app.use((_req, res, next) => {
      res.locals.requestId = "abc-123";
      next();
    });
    app.use(requireRole(provider, minimum));
    app.get("/", (_req, res) => {
      seen.reached = true;
      seen.editor = res.locals.editor;
      res.sendStatus(200);
    });
    app.use((error: unknown, _req: express.Request, res: express.Response, _next: unknown) => {
      seen.error = error;
      res.sendStatus(error instanceof HttpError ? error.status : 500);
    });
    running = await startApp(app);
    const response = await fetch(running.baseUrl);
    return { status: response.status, ...seen };
  }

  it("puts the editor, with the request's ID on their actor, where routes read it", async () => {
    const provider: EditorIdentityProvider = {
      identify: () =>
        Promise.resolve({ actor: systemActor("data_migration"), verified: true, role: "editor" }),
    };

    const result = await request(provider);

    expect(result.status).toBe(200);
    expect(result.editor).toMatchObject({
      verified: true,
      role: "editor",
      actor: { email: "system:data_migration", requestId: "abc-123" },
    });
  });

  it("refuses with a 401 a request the provider can't identify", async () => {
    const provider: EditorIdentityProvider = { identify: () => Promise.resolve(undefined) };

    const result = await request(provider);

    expect(result.status).toBe(401);
    expect(result.error).toBeInstanceOf(HttpError);
    expect(result.reached).toBe(false);
  });

  it("refuses with a 403 someone whose role is too low", async () => {
    const provider: EditorIdentityProvider = {
      identify: () =>
        Promise.resolve({ actor: systemActor("data_migration"), verified: true, role: "viewer" }),
    };

    const result = await request(provider);

    expect(result.status).toBe(403);
    expect(result.error).toBeInstanceOf(NoPermissionError);
    expect(result.reached).toBe(false);
  });

  it("refuses an editor where an admin is needed", async () => {
    const provider: EditorIdentityProvider = {
      identify: () =>
        Promise.resolve({ actor: systemActor("data_migration"), verified: true, role: "editor" }),
    };

    const result = await request(provider, "admin");

    expect(result.status).toBe(403);
    expect(result.reached).toBe(false);
  });

  it("refuses a role it doesn't know", async () => {
    const provider = {
      identify: () =>
        Promise.resolve({ actor: systemActor("data_migration"), verified: true, role: "owner" }),
    } as unknown as EditorIdentityProvider;

    const result = await request(provider, "viewer");

    expect(result.status).toBe(403);
    expect(result.reached).toBe(false);
  });

  it("passes a provider's failure on as an error, and never lets the request through", async () => {
    const failure = new Error("key server unreachable");
    const provider: EditorIdentityProvider = { identify: () => Promise.reject(failure) };

    const result = await request(provider);

    expect(result.status).toBe(500);
    expect(result.error).toBe(failure);
    expect(result.reached).toBe(false);
  });

  it("asks the provider on every request", async () => {
    const identify = vi.fn(() =>
      Promise.resolve({
        actor: systemActor("data_migration"),
        verified: false,
        role: "editor" as const,
      }),
    );

    await request({ identify });
    await request({ identify });

    expect(identify).toHaveBeenCalledTimes(2);
  });
});
