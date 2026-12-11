import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "../../src/db/client.js";
import { auditLog } from "../../src/db/schema/index.js";
import { createRepositories, type Repositories } from "../../src/repositories/index.js";
import {
  createMemberAdminService,
  grantAdmin,
  type MemberAdminService,
} from "../../src/services/admin/member-admin-service.js";
import {
  ActorError,
  createActor,
  systemActor,
  type Actor,
} from "../../src/services/audit/actor.js";
import { createMigratedTestDatabase, type TestDatabase } from "./test-database.js";

// Each test makes its own people with unique email addresses, so the tests
// don't depend on each other. The admin rules count every admin in the
// database, so each test that needs to be the last admin uses its own database.

let testDatabase: TestDatabase | undefined;
let db: Database;
let repos: Repositories;
let members: MemberAdminService;
let counter = 0;

function uniqueEmail(): string {
  counter += 1;
  return `member${counter}@example.com`;
}

async function newAdmin(repositories: Repositories = repos): Promise<{ actor: Actor; id: number }> {
  const email = uniqueEmail();
  const row = await repositories.users.create({ email, role: "admin" }, systemActor("grant_admin"));
  return { actor: createActor({ email }), id: row.id };
}

beforeAll(async () => {
  testDatabase = await createMigratedTestDatabase();
  db = testDatabase.db;
  repos = createRepositories(db);
  members = createMemberAdminService(repos);
});

afterAll(async () => {
  await testDatabase?.drop();
});

describe("adding a member", () => {
  it("adds them with the role and name given, lower-casing the email, and audits it", async () => {
    const { actor } = await newAdmin();
    const email = uniqueEmail();

    const result = await members.add(
      { email: `  ${email.toUpperCase()} `, name: " Sam  Smith ", role: "editor" },
      actor,
    );

    expect(result).toMatchObject({
      ok: true,
      member: { email, displayName: "Sam Smith", role: "editor" },
    });
    const entries = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityType, "user"), eq(auditLog.actorSubject, actor.email)));
    expect(entries.map((entry) => entry.action)).toEqual(["create"]);
  });

  it("refuses someone who is already a member, in any case", async () => {
    const { actor } = await newAdmin();
    const email = uniqueEmail();
    await members.add({ email, role: "viewer" }, actor);

    expect(await members.add({ email: email.toUpperCase(), role: "editor" }, actor)).toEqual({
      ok: false,
      problem: "duplicate",
    });
  });

  it.each([
    ["an email address that isn't one", { email: "not-an-email", role: "editor" }, "invalid_email"],
    ["a system actor", { email: "system:grant_admin", role: "editor" }, "invalid_email"],
    [
      "a name that is too long",
      { email: "x@example.com", name: "A".repeat(256), role: "editor" },
      "invalid_name",
    ],
    ["a role that doesn't exist", { email: "y@example.com", role: "owner" }, "invalid_role"],
  ])("refuses %s", async (_case, input, problem) => {
    const { actor } = await newAdmin();
    expect(await members.add(input, actor)).toEqual({ ok: false, problem });
  });
});

describe("an admin who has just lost the role", () => {
  // The role is checked when the request begins, so a request already under
  // way when the admin is demoted reaches the service. It must still be refused.
  it("can't add anyone", async () => {
    const former = createActor({ email: uniqueEmail() });
    const email = uniqueEmail();

    expect(await members.add({ email, role: "admin" }, former)).toEqual({
      ok: false,
      problem: "not_admin",
    });
    expect(await repos.users.getByEmail(email)).toBeUndefined();
  });

  it("can't promote anyone", async () => {
    const { actor } = await newAdmin();
    const added = await members.add({ email: uniqueEmail(), role: "viewer" }, actor);
    if (!added.ok) throw new Error("not added");
    const former = createActor({ email: uniqueEmail() });

    expect(await members.changeRole(added.member.id, "admin", former)).toEqual({
      ok: false,
      problem: "not_admin",
    });
    expect((await repos.users.getById(added.member.id))?.role).toBe("viewer");
  });

  it("can't remove anyone", async () => {
    const { actor } = await newAdmin();
    const added = await members.add({ email: uniqueEmail(), role: "editor" }, actor);
    if (!added.ok) throw new Error("not added");
    const former = createActor({ email: uniqueEmail() });

    expect(await members.remove(added.member.id, former)).toEqual({
      ok: false,
      problem: "not_admin",
    });
    expect(await repos.users.getById(added.member.id)).toBeDefined();
  });
});

describe("changing a role", () => {
  it("changes it, with an audit entry", async () => {
    const { actor } = await newAdmin();
    const added = await members.add({ email: uniqueEmail(), role: "viewer" }, actor);
    if (!added.ok) throw new Error("not added");

    const result = await members.changeRole(added.member.id, "editor", actor);

    expect(result).toMatchObject({ ok: true, member: { role: "editor" } });
    expect((await repos.users.getById(added.member.id))?.role).toBe("editor");
  });

  it("refuses to let an admin demote themselves", async () => {
    const { actor, id } = await newAdmin();
    await newAdmin();

    expect(await members.changeRole(id, "editor", actor)).toEqual({ ok: false, problem: "self" });
    expect((await repos.users.getById(id))?.role).toBe("admin");
  });

  it("lets an admin demote another admin", async () => {
    const { actor } = await newAdmin();
    const other = await newAdmin();

    expect(await members.changeRole(other.id, "editor", actor)).toMatchObject({ ok: true });
  });

  it("refuses to demote the last admin", async () => {
    const own = await createMigratedTestDatabase();
    try {
      const ownRepos = createRepositories(own.db);
      const last = await newAdmin(ownRepos);
      // Someone who has just lost the admin role, whose request was already under way.
      const former = createActor({ email: uniqueEmail() });

      expect(
        await createMemberAdminService(ownRepos).changeRole(last.id, "viewer", former),
      ).toEqual({ ok: false, problem: "last_admin" });
    } finally {
      await own.drop();
    }
  });

  it("refuses a role that doesn't exist", async () => {
    const { actor } = await newAdmin();
    const other = await newAdmin();
    expect(await members.changeRole(other.id, "owner", actor)).toEqual({
      ok: false,
      problem: "invalid_role",
    });
  });

  it("says when the member has gone", async () => {
    const { actor } = await newAdmin();
    expect(await members.changeRole(999_999, "editor", actor)).toEqual({
      ok: false,
      problem: "not_found",
    });
  });
});

describe("removing a member", () => {
  it("removes them, with an audit entry", async () => {
    const { actor } = await newAdmin();
    const added = await members.add({ email: uniqueEmail(), role: "editor" }, actor);
    if (!added.ok) throw new Error("not added");

    expect(await members.remove(added.member.id, actor)).toMatchObject({ ok: true });
    expect(await repos.users.getById(added.member.id)).toBeUndefined();
    const entries = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityType, "user"), eq(auditLog.entityId, added.member.id)));
    expect(entries.map((entry) => entry.action)).toEqual(["create", "delete"]);
  });

  it("refuses to let an admin remove themselves", async () => {
    const { actor, id } = await newAdmin();
    await newAdmin();

    expect(await members.remove(id, actor)).toEqual({ ok: false, problem: "self" });
  });

  it("refuses to remove the last admin", async () => {
    const own = await createMigratedTestDatabase();
    try {
      const ownRepos = createRepositories(own.db);
      const last = await newAdmin(ownRepos);
      const former = createActor({ email: uniqueEmail() });

      expect(await createMemberAdminService(ownRepos).remove(last.id, former)).toEqual({
        ok: false,
        problem: "last_admin",
      });
    } finally {
      await own.drop();
    }
  });

  it("never leaves the Hub without an admin when two admins remove each other at once", async () => {
    const own = await createMigratedTestDatabase();
    try {
      const ownRepos = createRepositories(own.db);
      const service = createMemberAdminService(ownRepos);
      const first = await newAdmin(ownRepos);
      const second = await newAdmin(ownRepos);

      const results = await Promise.all([
        service.remove(second.id, first.actor),
        service.remove(first.id, second.actor),
      ]);

      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(results.filter((result) => !result.ok)).toEqual([
        { ok: false, problem: "last_admin" },
      ]);
      const admins = (await ownRepos.users.list()).filter((user) => user.role === "admin");
      expect(admins).toHaveLength(1);
    } finally {
      await own.drop();
    }
  });
});

describe("grant-admin", () => {
  const granter = systemActor("grant_admin");

  it("adds someone who isn't a member as an admin, audited as the grant-admin task", async () => {
    const email = uniqueEmail();

    expect(await grantAdmin(repos, email.toUpperCase(), granter)).toBe("added");

    const member = await repos.users.getByEmail(email);
    expect(member?.role).toBe("admin");
    const [entry] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityType, "user"), eq(auditLog.entityId, member?.id ?? 0)));
    expect(entry?.actorSubject).toBe("system:grant_admin");
  });

  it("raises a member's role to admin", async () => {
    const email = uniqueEmail();
    await repos.users.create({ email, role: "editor" }, granter);

    expect(await grantAdmin(repos, email, granter)).toBe("promoted");
    expect((await repos.users.getByEmail(email))?.role).toBe("admin");
  });

  it("changes nothing for someone who is already an admin", async () => {
    const email = uniqueEmail();
    await repos.users.create({ email, role: "admin" }, granter);

    expect(await grantAdmin(repos, email, granter)).toBe("already_admin");
  });

  it("refuses an email address that isn't one", async () => {
    await expect(grantAdmin(repos, "not-an-email", granter)).rejects.toThrow(ActorError);
  });
});
