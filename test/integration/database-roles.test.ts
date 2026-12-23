import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "../../src/db/client.js";
import * as schema from "../../src/db/schema/index.js";
import { createRepositories } from "../../src/repositories/index.js";
import { grantAdmin } from "../../src/services/admin/member-admin-service.js";
import { createActor, systemActor } from "../../src/services/audit/actor.js";
import {
  createMigratedTestDatabase,
  postgresErrorCode,
  type TestDatabase,
} from "./test-database.js";

// The migration makes two users with only the access they need. These tests
// connect as the owner, then act as each user, to check what they can and
// can't do. Neither user has a password, so they can't sign in directly.

const INSUFFICIENT_PRIVILEGE = "42501";
const APP_USER = "hub_app";
const ROLE_ASSIGNMENT_USER = "hub_ecs_task_role_assignment";

let testDatabase: TestDatabase | undefined;
const pools: pg.Pool[] = [];

beforeAll(async () => {
  testDatabase = await createMigratedTestDatabase();
});

afterAll(async () => {
  await Promise.all(pools.map((pool) => pool.end()));
  await testDatabase?.drop();
});

/** A database handle whose every connection acts as the given user. */
function actingAs(user: string): Database {
  if (testDatabase === undefined) throw new Error("the test database was not created");
  // The server sets the role as each connection starts, before any query.
  const pool = new pg.Pool({ connectionString: testDatabase.url, options: `-c role=${user}` });
  pools.push(pool);
  return drizzle({ client: pool, schema });
}

function owner(): Database {
  if (testDatabase === undefined) throw new Error("the test database was not created");
  return testDatabase.db;
}

describe("the web app's database user", () => {
  it("reads and writes the app's tables", async () => {
    const repos = createRepositories(actingAs(APP_USER));
    const actor = createActor({ email: "someone@example.gov.uk" });

    const created = await repos.transaction((tx) =>
      tx.users.create({ email: "app-made@example.gov.uk", role: "editor" }, actor),
    );
    const found = await repos.users.getByEmail("app-made@example.gov.uk");

    expect(found?.id).toBe(created.id);
  });

  it("can read the search view", async () => {
    const result = await actingAs(APP_USER).execute(sql`SELECT count(*) FROM search_index`);

    expect(result.rows).toHaveLength(1);
  });

  it("can add to the audit log but not change or remove an entry", async () => {
    const actor = createActor({ email: "someone@example.gov.uk" });
    await createRepositories(owner()).transaction((tx) =>
      tx.users.create({ email: "audited-by-owner@example.gov.uk", role: "viewer" }, actor),
    );
    const db = actingAs(APP_USER);

    // The app's own write adds an audit entry in the same transaction.
    await createRepositories(db).transaction((tx) =>
      tx.users.create({ email: "audited-by-app@example.gov.uk", role: "viewer" }, actor),
    );

    expect(
      await postgresErrorCode(() => db.execute(sql`UPDATE audit_log SET actor_name = 'x'`)),
    ).toBe(INSUFFICIENT_PRIVILEGE);
    expect(await postgresErrorCode(() => db.execute(sql`DELETE FROM audit_log`))).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
    expect(await postgresErrorCode(() => db.execute(sql`TRUNCATE audit_log`))).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
  });

  it("can't change the schema", async () => {
    const db = actingAs(APP_USER);

    expect(await postgresErrorCode(() => db.execute(sql`CREATE TABLE sneaky (id int)`))).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
    expect(await postgresErrorCode(() => db.execute(sql`DROP TABLE tools CASCADE`))).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
    expect(
      await postgresErrorCode(() => db.execute(sql`ALTER TABLE tools ADD COLUMN sneaky int`)),
    ).toBe(INSUFFICIENT_PRIVILEGE);
    expect(
      await postgresErrorCode(() =>
        db.execute(sql`DROP TRIGGER audit_log_no_update_or_delete ON audit_log`),
      ),
    ).toBe(INSUFFICIENT_PRIVILEGE);
  });

  it("can only read the search view", async () => {
    const result = await owner().execute<{ select: boolean; write: boolean }>(sql`
      SELECT has_table_privilege(${APP_USER}, 'search_index', 'SELECT') AS "select",
             has_table_privilege(${APP_USER}, 'search_index', 'INSERT, UPDATE, DELETE') AS write`);

    expect(result.rows[0]).toEqual({ select: true, write: false });
  });

  it("can use a table a later migration adds", async () => {
    await owner().execute(sql`CREATE TABLE added_later (id int)`);

    expect(
      await postgresErrorCode(() => actingAs(APP_USER).execute(sql`SELECT * FROM added_later`)),
    ).toBeUndefined();
  });
});

describe("the role assignment task's database user", () => {
  it("makes someone an admin, and the change is audited", async () => {
    const repos = createRepositories(actingAs(ROLE_ASSIGNMENT_USER));

    const added = await grantAdmin(repos, "first.admin@example.gov.uk", systemActor("grant_admin"));
    const again = await grantAdmin(repos, "first.admin@example.gov.uk", systemActor("grant_admin"));
    const audit = await owner().execute(
      sql`SELECT actor_subject FROM audit_log WHERE changed_fields::text LIKE '%role%' AND actor_subject = 'system:grant_admin'`,
    );

    expect(added).toBe("added");
    expect(again).toBe("already_admin");
    expect(audit.rows.length).toBeGreaterThan(0);
  });

  it("raises an existing member to admin", async () => {
    const actor = createActor({ email: "someone@example.gov.uk" });
    await createRepositories(owner()).transaction((tx) =>
      tx.users.create({ email: "to.promote@example.gov.uk", role: "viewer" }, actor),
    );

    const result = await grantAdmin(
      createRepositories(actingAs(ROLE_ASSIGNMENT_USER)),
      "to.promote@example.gov.uk",
      systemActor("grant_admin"),
    );

    expect(result).toBe("promoted");
  });

  it("can't read or change anything else", async () => {
    const db = actingAs(ROLE_ASSIGNMENT_USER);

    expect(await postgresErrorCode(() => db.execute(sql`SELECT * FROM tools`))).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
    expect(await postgresErrorCode(() => db.execute(sql`DELETE FROM users`))).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
    expect(
      await postgresErrorCode(() => db.execute(sql`UPDATE audit_log SET actor_name = 'x'`)),
    ).toBe(INSUFFICIENT_PRIVILEGE);
    expect(await postgresErrorCode(() => db.execute(sql`CREATE TABLE sneaky (id int)`))).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
  });
});

describe("both users", () => {
  it("have no password, so they can only sign in with an IAM token", async () => {
    const result = await owner().execute<{ rolname: string; rolpassword: string | null }>(
      sql`SELECT rolname, rolpassword FROM pg_authid WHERE rolname IN (${APP_USER}, ${ROLE_ASSIGNMENT_USER})`,
    );

    expect(result.rows).toHaveLength(2);
    expect(result.rows.every((row) => row.rolpassword === null)).toBe(true);
  });
});
