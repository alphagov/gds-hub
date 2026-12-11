import { eq } from "drizzle-orm";
import { users } from "../db/schema/index.js";
import { toRepositoryError } from "./errors.js";
import type { Executor } from "./executor.js";
import { createRepository, type RecordOf, type Repository } from "./repository.js";

/** The roles a person can have, lowest first. A person with no row in `users` is a viewer. */
export const USER_ROLES = users.role.enumValues;

export type UserRole = (typeof USER_ROLES)[number];

export type UserRecord = RecordOf<typeof users>;

/** The `users` table: the audited reads and writes every table has, plus a lookup by email. */
export interface UserRepository extends Repository<typeof users> {
  /** The person with this email address, matched without regard to case. */
  getByEmail(email: string): Promise<UserRecord | undefined>;
}

const base = createRepository(users, "user");

export function createUserRepository(executor: Executor): UserRepository {
  const read = async <R>(operation: () => Promise<R>): Promise<R> => {
    try {
      return await operation();
    } catch (error) {
      throw toRepositoryError(error, "user", "read");
    }
  };

  return {
    ...base(executor),

    getByEmail: (email) =>
      read(async () => {
        // Emails are stored in lower case (the database checks), so this finds any spelling.
        const [row] = await executor
          .select()
          .from(users)
          .where(eq(users.email, email.trim().toLowerCase()));
        return row;
      }),
  };
}
