// Starts the built app with sign-in switched on (EDIT_MODE=jwt) against its
// own freshly seeded database, for the signed-in-*.spec.ts tests. Run by
// Playwright's webServer, after `npm run build`:
//
//   node --import tsx test/e2e/support/serve-signed-in.ts
//
// It drops and recreates a database called gdshub_e2e_signed_in on the
// DATABASE_URL server (local servers only, as for db:reset), migrates it and
// loads the synthetic seed, so the seed's people are there whatever state the
// developer's own database is in.

import { existsSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { connect } from "../../../src/db/client.js";
import { assertLocalDatabase } from "../../../src/db/local-database.js";
import { runMigrations } from "../../../src/db/migrate.js";
import { seedDatabase } from "../../../src/db/seed/seed.js";

const DATABASE_NAME = "gdshub_e2e_signed_in";

const serverUrl = process.env.DATABASE_URL;
if (!serverUrl) throw new Error("DATABASE_URL is not set");
assertLocalDatabase({ nodeEnv: "test", databaseUrl: serverUrl });

const url = new URL(serverUrl);
url.pathname = `/${DATABASE_NAME}`;
const databaseUrl = url.toString();

const admin = new pg.Client({ connectionString: serverUrl });
await admin.connect();
try {
  await admin.query(`DROP DATABASE IF EXISTS "${DATABASE_NAME}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${DATABASE_NAME}"`);
} finally {
  await admin.end();
}

const connection = connect(databaseUrl);
try {
  await runMigrations(connection.db);
  await seedDatabase(connection.db);
} finally {
  await connection.close();
}

process.env.DATABASE_URL = databaseUrl;
// The built server starts listening when it is imported. The path is in a
// variable because TypeScript has no declarations for build output.
const SERVER_ENTRY = "../../../dist/server.js";
if (!existsSync(path.join(import.meta.dirname, SERVER_ENTRY))) {
  throw new Error("dist/server.js doesn't exist: run npm run build first");
}
await import(SERVER_ENTRY);
