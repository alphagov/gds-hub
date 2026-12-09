import { sql } from "drizzle-orm";
import { check, pgTable, varchar } from "drizzle-orm/pg-core";
import { id, timestamps } from "./columns.js";
import { userRole } from "./enums.js";

/**
 * The people who can sign in, and the role each has. Nothing here is a
 * credential: a person is known by their email address, and how they prove it
 * is up to the sign-in, which doesn't exist yet.
 */
export const users = pgTable(
  "users",
  {
    id: id(),
    // Always lower case, so one person can't be added twice by changing the case.
    email: varchar("email", { length: 255 }).notNull().unique("users_email_unique"),
    displayName: varchar("display_name", { length: 255 }),
    role: userRole("role").notNull().default("viewer"),
    ...timestamps(),
  },
  (t) => [
    check("users_email_lower_case", sql`${t.email} = lower(${t.email})`),
    // The same loose rule as createActor in src/services/audit/actor.ts. A
    // "system:" actor has no @, so it can never be a user.
    check(
      "users_email_format",
      sql`${t.email} ~ '^[^[:space:]@]+@[^[:space:]@]+\\.[^[:space:]@]+$'`,
    ),
  ],
);
