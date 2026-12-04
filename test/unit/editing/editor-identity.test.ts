import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTestModeIdentity,
  TEST_MODE_ACTOR_EMAIL,
  TEST_MODE_WARNING,
} from "../../../src/editing/test-mode.js";
import {
  requireEditor,
  type EditorIdentityProvider,
} from "../../../src/editing/editor-identity.js";
import { HttpError } from "../../../src/lib/http-error.js";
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

  it("says plainly that nobody is signed in", () => {
    expect(TEST_MODE_WARNING).toMatch(/test mode/i);
    expect(TEST_MODE_WARNING).toMatch(/not signed in/i);
  });
});

describe("requireEditor", () => {
  let running: RunningApp | undefined;

  afterEach(async () => {
    await running?.close();
    running = undefined;
  });

  /** Makes one real request through requireEditor and reports what the route and error handler saw. */
  async function request(provider: EditorIdentityProvider) {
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
    app.use(requireEditor(provider));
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
      identify: () => Promise.resolve({ actor: systemActor("data_migration"), verified: true }),
    };

    const result = await request(provider);

    expect(result.status).toBe(200);
    expect(result.editor).toMatchObject({
      verified: true,
      actor: { email: "system:data_migration", requestId: "abc-123" },
    });
  });

  it("refuses a request the provider can't identify, so a real provider can say no", async () => {
    const provider: EditorIdentityProvider = { identify: () => Promise.resolve(undefined) };

    const result = await request(provider);

    expect(result.status).toBe(403);
    expect(result.error).toBeInstanceOf(HttpError);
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
      Promise.resolve({ actor: systemActor("data_migration"), verified: false }),
    );

    await request({ identify });
    await request({ identify });

    expect(identify).toHaveBeenCalledTimes(2);
  });
});
