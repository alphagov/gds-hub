import {
  RepositoryError,
  USER_ROLES,
  type TransactionRepositories,
  type UserRecord,
  type UserRole,
} from "../../repositories/index.js";
import { ActorError, createActor, normaliseName, type Actor } from "../audit/actor.js";

// The rules for managing who can edit the Hub. Every change goes through
// repos.users, so it is audited like any other write.

/** What an admin typed to add someone. */
export interface NewMemberInput {
  readonly email: string;
  readonly name?: string | undefined;
  readonly role: string;
}

/** Why a change to the members was refused. */
export type MemberProblem =
  /** The email address is missing or isn't an email address. */
  | "invalid_email"
  /** The name is too long or has characters a name can't have. */
  | "invalid_name"
  /** No role was chosen, or one that doesn't exist. */
  | "invalid_role"
  /** Someone with that email address is already a member. */
  | "duplicate"
  /** An admin can't remove or demote themselves. */
  | "self"
  /** The Hub must always have at least one admin. */
  | "last_admin"
  /** The member has gone, for example removed by another admin. */
  | "not_found"
  /** The admin making the change has lost the role since their request began. */
  | "not_admin";

export type MemberResult =
  | { readonly ok: true; readonly member: UserRecord }
  | { readonly ok: false; readonly problem: MemberProblem };

export interface MemberAdminService {
  /** Everyone in `users`, in email order. */
  list(): Promise<UserRecord[]>;
  find(id: number): Promise<UserRecord | undefined>;
  /** Adds someone. The email is trimmed and lower-cased. */
  add(input: NewMemberInput, actor: Actor): Promise<MemberResult>;
  /** Changes someone's role. Refused for the admin making the change, and for the last admin. */
  changeRole(id: number, role: string, actor: Actor): Promise<MemberResult>;
  /** Removes someone, so they become a viewer. Refused for the admin making the change, and for the last admin. */
  remove(id: number, actor: Actor): Promise<MemberResult>;
}

export type MemberRepositories = Pick<TransactionRepositories, "users" | "transaction">;

/** The role, if it is one the Hub has. */
export function roleFrom(value: unknown): UserRole | undefined {
  return USER_ROLES.find((role) => role === value);
}

function refuse(problem: MemberProblem): MemberResult {
  return { ok: false, problem };
}

/** The checked email and name, or what is wrong with them. */
function checkedPerson(
  input: NewMemberInput,
): { email: string; name: string | undefined } | MemberProblem {
  let email: string;
  try {
    // The same rule as the audit log uses for an editor, so anyone added can sign in and edit.
    email = createActor({ email: input.email }).email;
  } catch (error) {
    if (error instanceof ActorError) return "invalid_email";
    throw error;
  }
  try {
    return { email, name: normaliseName(input.name) };
  } catch (error) {
    if (error instanceof ActorError) return "invalid_name";
    throw error;
  }
}

/** True if the actor is one of the admins locked in this transaction. */
function isLockedAdmin(admins: readonly UserRecord[], actor: Actor): boolean {
  return admins.some((admin) => admin.email === actor.email);
}

function byEmail(a: UserRecord, b: UserRecord): number {
  return a.email.localeCompare(b.email, "en-GB");
}

export function createMemberAdminService(repositories: MemberRepositories): MemberAdminService {
  /**
   * Runs a change to one member inside a transaction that has locked every
   * admin first, so two admins can't each demote or remove the other and
   * leave the Hub with nobody to manage access. The actor's role was checked
   * when the request began, so it is checked again under the lock.
   */
  function guarded(
    id: number,
    actor: Actor,
    leavesAdmin: (member: UserRecord) => boolean,
    change: (users: TransactionRepositories["users"], member: UserRecord) => Promise<UserRecord>,
  ): Promise<MemberResult> {
    return repositories.transaction(async (tx) => {
      const admins = await tx.users.lockAdmins();
      const member = await tx.users.getById(id);
      if (member === undefined) return refuse("not_found");
      if (leavesAdmin(member)) {
        if (member.email === actor.email) return refuse("self");
        if (member.role === "admin" && admins.length <= 1) return refuse("last_admin");
      }
      if (!isLockedAdmin(admins, actor)) return refuse("not_admin");
      return { ok: true, member: await change(tx.users, member) };
    });
  }

  return {
    async list() {
      return (await repositories.users.list()).sort(byEmail);
    },

    find: (id) => repositories.users.getById(id),

    async add(input, actor) {
      const person = checkedPerson(input);
      if (typeof person === "string") return refuse(person);
      const role = roleFrom(input.role);
      if (role === undefined) return refuse("invalid_role");
      return repositories.transaction(async (tx) => {
        // The actor's role was checked when the request began; check it again under the lock.
        if (!isLockedAdmin(await tx.users.lockAdmins(), actor)) return refuse("not_admin");
        if ((await tx.users.getByEmail(person.email)) !== undefined) return refuse("duplicate");
        try {
          const member = await tx.users.create(
            { email: person.email, displayName: person.name ?? null, role },
            actor,
            { changeSummary: `Added as ${role}` },
          );
          return { ok: true, member };
        } catch (error) {
          // Someone else added the same person since the check above.
          if (error instanceof RepositoryError && error.kind === "duplicate") {
            return refuse("duplicate");
          }
          throw error;
        }
      });
    },

    async changeRole(id, value, actor) {
      const role = roleFrom(value);
      if (role === undefined) return refuse("invalid_role");
      return guarded(
        id,
        actor,
        (member) => member.role === "admin" && role !== "admin",
        async (users, member) =>
          (
            await users.update(member.id, { role }, actor, {
              changeSummary: `Role changed to ${role}`,
            })
          ).record,
      );
    },

    remove(id, actor) {
      return guarded(
        id,
        actor,
        () => true,
        (users, member) => users.remove(member.id, actor),
      );
    },
  };
}

/** What grantAdmin did. */
export type GrantAdminResult = "added" | "promoted" | "already_admin";

/**
 * Makes someone an admin: adds them if they aren't a member, or raises their
 * role. For `npm run grant-admin`, which makes the first admin in a database
 * that has none. Throws ActorError if the email isn't an email address.
 */
export async function grantAdmin(
  repositories: MemberRepositories,
  email: string,
  actor: Actor,
): Promise<GrantAdminResult> {
  const checked = createActor({ email }).email;
  return repositories.transaction(async (tx) => {
    const member = await tx.users.getByEmail(checked);
    if (member === undefined) {
      await tx.users.create({ email: checked, role: "admin" }, actor, {
        changeSummary: "Made an admin by grant-admin",
      });
      return "added";
    }
    if (member.role === "admin") return "already_admin";
    await tx.users.update(member.id, { role: "admin" }, actor, {
      changeSummary: "Made an admin by grant-admin",
    });
    return "promoted";
  });
}
