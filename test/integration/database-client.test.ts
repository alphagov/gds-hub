import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, type DatabaseConnection } from "../../src/db/client.js";
import { createTestDatabase, postgresErrorCode, type TestDatabase } from "./test-database.js";

// Postgres raises query_canceled when statement_timeout stops a statement.
const QUERY_CANCELED = "57014";

let testDatabase: TestDatabase | undefined;

beforeAll(async () => {
  testDatabase = await createTestDatabase();
});

afterAll(async () => {
  await testDatabase?.drop();
});

function databaseUrl(): string {
  if (testDatabase === undefined) throw new Error("the test database was not created");
  return testDatabase.url;
}

async function withConnection(
  options: Parameters<typeof connect>[1],
  work: (connection: DatabaseConnection) => Promise<void>,
): Promise<void> {
  const connection = connect(databaseUrl(), options);
  try {
    await work(connection);
  } finally {
    await connection.close();
  }
}

describe("the database client", () => {
  it("cancels a statement that runs longer than the statement timeout", async () => {
    await withConnection({ statementTimeoutMs: 100 }, async ({ db }) => {
      const code = await postgresErrorCode(() => db.execute(sql`SELECT pg_sleep(2)`));

      expect(code).toBe(QUERY_CANCELED);
    });
  });

  it("runs statements without a limit when no timeout is set", async () => {
    await withConnection({}, async ({ db }) => {
      const result = await db.execute(sql`SELECT pg_sleep(0.2), 1 AS ok`);

      expect(result.rows[0]).toMatchObject({ ok: 1 });
    });
  });
});

describe("the database client with a password function", () => {
  function urlWithoutPassword(): URL {
    const url = new URL(databaseUrl());
    url.password = "";
    return url;
  }

  it("connects, asking the function for the password each time it opens a connection", async () => {
    const password = decodeURIComponent(new URL(databaseUrl()).password);
    let asked = 0;
    const getPassword = (): Promise<string> => {
      asked += 1;
      return Promise.resolve(password);
    };

    await withConnection({ getPassword }, async ({ db }) => {
      // Two statements at once need two connections.
      await Promise.all([db.execute(sql`SELECT pg_sleep(0.2)`), db.execute(sql`SELECT 1`)]);
    });

    expect(asked).toBeGreaterThanOrEqual(2);
  });

  it("uses the function's password, not one from the address", async () => {
    const real = decodeURIComponent(new URL(databaseUrl()).password);
    const url = urlWithoutPassword();
    url.password = "not-the-password";
    const connection = connect(url.toString(), { getPassword: () => Promise.resolve(real) });
    try {
      const result = await connection.db.execute(sql`SELECT 1 AS ok`);

      expect(result.rows[0]).toMatchObject({ ok: 1 });
    } finally {
      await connection.close();
    }
  });

  it("refuses an address that asks for a weaker kind of TLS", () => {
    const url = urlWithoutPassword();
    url.searchParams.set("sslmode", "require");

    expect(() => connect(url.toString(), { getPassword: () => Promise.resolve("x") })).toThrow(
      /sslmode=verify-full/,
    );
  });
});
