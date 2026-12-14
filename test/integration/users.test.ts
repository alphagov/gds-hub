import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "../../src/db/client.js";
import { auditLog, users } from "../../src/db/schema/index.js";
import { seedDatabase } from "../../src/db/seed/seed.js";
import { createRepositories, type Repositories } from "../../src/repositories/index.js";
import { createActor } from "../../src/services/audit/actor.js";
import {
  CHECK_VIOLATION,
  createMigratedTestDatabase,
  postgresErrorCode,
  UNIQUE_VIOLATION,
  type TestDatabase,
} from "./test-database.js";

// Tests in this file share one database. Each test makes its own users with
// unique email addresses, so the tests don't depend on each other.

const admin = createActor({ email: "admin@example.com", requestId: "test-request-1" });

let testDatabase: TestDatabase | undefined;
let db: Database;
let repos: Repositories;
let counter = 0;

function uniqueEmail(): string {
  counter += 1;
  return `person${counter}@example.com`;
}

function auditEntriesFor(id: number) {
  return db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.entityType, "user"), eq(auditLog.entityId, id)))
    .orderBy(auditLog.id);
}

beforeAll(async () => {
  testDatabase = await createMigratedTestDatabase();
  db = testDatabase.db;
  repos = createRepositories(db);
});

afterAll(async () => {
  await testDatabase?.drop();
});

describe("the users table", () => {
  it("makes a new person a viewer unless a role is given", async () => {
    const created = await repos.users.create({ email: uniqueEmail() }, admin);

    expect(created.role).toBe("viewer");
    expect(created.displayName).toBeNull();
  });

  it("stores each of the three roles", async () => {
    for (const role of ["viewer", "editor", "admin"] as const) {
      const created = await repos.users.create({ email: uniqueEmail(), role }, admin);
      expect(created.role).toBe(role);
    }
  });

  it("refuses a role that does not exist", async () => {
    const code = await postgresErrorCode(() =>
      db.execute(sql`INSERT INTO users (email, role) VALUES (${uniqueEmail()}, 'owner')`),
    );

    expect(code).toBe("22P02");
  });

  it("refuses the same email address twice", async () => {
    const email = uniqueEmail();
    await repos.users.create({ email }, admin);

    await expect(repos.users.create({ email }, admin)).rejects.toMatchObject({
      kind: "duplicate",
    });
  });

  it("refuses an email address that differs only by case", async () => {
    const email = uniqueEmail();
    await repos.users.create({ email }, admin);

    const code = await postgresErrorCode(() =>
      db.execute(sql`INSERT INTO users (email) VALUES (${email.toUpperCase()})`),
    );

    expect([UNIQUE_VIOLATION, CHECK_VIOLATION]).toContain(code);
  });

  it("refuses an email address that is not lower case", async () => {
    const code = await postgresErrorCode(() =>
      db.execute(sql`INSERT INTO users (email) VALUES (${"Mixed.Case@example.com"})`),
    );

    expect(code).toBe(CHECK_VIOLATION);
  });

  it("refuses a value that is not an email address", async () => {
    for (const value of ["not-an-email", "two words@example.com", "system:seed", ""]) {
      const code = await postgresErrorCode(() =>
        db.execute(sql`INSERT INTO users (email) VALUES (${value})`),
      );
      expect(code, value).toBe(CHECK_VIOLATION);
    }
  });
});

describe("changes to users", () => {
  it("records who created a person, with their email and role", async () => {
    const created = await repos.users.create({ email: uniqueEmail(), role: "editor" }, admin);

    const entries = await auditEntriesFor(created.id);

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: "create",
      actorName: admin.email,
      actorSubject: admin.email,
      requestId: "test-request-1",
    });
    expect(entries[0]?.after).toMatchObject({ email: created.email, role: "editor" });
  });

  it("records the old and new role when a role changes", async () => {
    const created = await repos.users.create({ email: uniqueEmail() }, admin);

    await repos.users.update(created.id, { role: "admin" }, admin);

    const entries = await auditEntriesFor(created.id);
    const update = entries.find((entry) => entry.action === "update");
    expect(update?.changedFields).toEqual(["role"]);
    expect(update?.before).toMatchObject({ role: "viewer" });
    expect(update?.after).toMatchObject({ role: "admin" });
  });

  it("records the person's details when they are removed", async () => {
    const created = await repos.users.create({ email: uniqueEmail() }, admin);

    await repos.users.remove(created.id, admin);

    const entries = await auditEntriesFor(created.id);
    const removal = entries.find((entry) => entry.action === "delete");
    expect(removal?.before).toMatchObject({ email: created.email });
    expect(await repos.users.getById(created.id)).toBeUndefined();
  });

  it("keeps nothing when a later step in the same transaction fails", async () => {
    const email = uniqueEmail();

    await expect(
      repos.transaction(async (transactionRepos) => {
        await transactionRepos.users.create({ email }, admin);
        throw new Error("something later in the transaction failed");
      }),
    ).rejects.toThrow("something later");

    const rows = await db.select().from(users).where(eq(users.email, email));
    expect(rows).toEqual([]);
  });
});

describe("finding a person by email", () => {
  it("finds them whatever the case or spaces around the address", async () => {
    const email = uniqueEmail();
    const created = await repos.users.create({ email }, admin);

    expect(await repos.users.getByEmail(`  ${email.toUpperCase()} `)).toEqual(created);
  });

  it("finds nobody for an address that isn't a member", async () => {
    expect(await repos.users.getByEmail("nobody@example.com")).toBeUndefined();
  });
});

describe("the synthetic seed", () => {
  it("adds example people in every role, each with a create audit entry", async () => {
    const seeded = await createMigratedTestDatabase();
    try {
      await seedDatabase(seeded.db);

      const rows = await seeded.db.select().from(users);
      expect(new Set(rows.map((row) => row.role))).toEqual(new Set(["viewer", "editor", "admin"]));
      expect(rows.every((row) => row.email.endsWith("@example.com"))).toBe(true);

      const entries = await seeded.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.entityType, "user"), eq(auditLog.action, "create")));
      expect(entries.map((entry) => entry.entityId).sort()).toEqual(
        rows.map((row) => row.id).sort(),
      );
    } finally {
      await seeded.drop();
    }
  });
});
