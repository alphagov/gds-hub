/**
 * Who made a change, as recorded in every audit_log entry.
 *
 * `email` is the editor's email address from the verified Lambda@Edge JWT, or
 * a system actor such as "system:data_migration". It is stored as
 * actor_subject. actor_name is the editor's name when the token has one, and
 * the email otherwise.
 */
export interface Actor {
  readonly email: string;
  /** The editor's name from the verified token, for "last edited by". Never set for a system actor. */
  readonly name?: string;
  /** The request that made the change, for tracing it in the logs. */
  readonly requestId?: string;
}

export interface ActorInput {
  readonly email: string;
  readonly name?: string | undefined;
  readonly requestId?: string | undefined;
}

/** The system actors, and the email recorded for each. */
export const SYSTEM_ACTORS = {
  data_migration: "system:data_migration",
  /** Editing in test mode, before anyone is signed in. The change is unverified. */
  unauthenticated_test_mode: "system:unauthenticated_test_mode",
  /** `npm run grant-admin`, which makes the first admin. */
  grant_admin: "system:grant_admin",
  /**
   * The content sync, which writes pages from the content repository. The
   * person behind each change is in the content repository's history.
   */
  content_sync: "system:content_sync",
} as const;

export type SystemActorName = keyof typeof SYSTEM_ACTORS;

/** Recorded for every change the migration from the current Hub makes. */
export const DATA_MIGRATION_ACTOR_EMAIL = SYSTEM_ACTORS.data_migration;

/** The length of audit_log.actor_name and actor_subject. */
const MAX_EMAIL_LENGTH = 255;
/** The length of audit_log.actor_name and users.display_name. */
export const MAX_NAME_LENGTH = 255;
// Control characters, including line breaks, never belong in a name.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;
const SYSTEM_PREFIX = "system:";
// Deliberately loose: the address has already been checked by Google sign-in.
// This only stops values that are clearly not an email address.
const EMAIL_ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// The same rule the request ID middleware applies. 128 is the length of
// audit_log.request_id.
const REQUEST_ID = /^[A-Za-z0-9._-]{1,128}$/;
const SYSTEM_ACTOR_EMAILS: ReadonlySet<string> = new Set(Object.values(SYSTEM_ACTORS));

/** An actor that can't be recorded. The message never includes the rejected value. */
export class ActorError extends Error {
  override readonly name = "ActorError";
}

function isEditorEmail(email: string): boolean {
  return (
    email.length <= MAX_EMAIL_LENGTH &&
    !email.startsWith(SYSTEM_PREFIX) &&
    EMAIL_ADDRESS.test(email)
  );
}

function checkedRequestId(requestId: string | undefined): string | undefined {
  if (requestId !== undefined && !REQUEST_ID.test(requestId)) {
    throw new ActorError("the request ID is not valid");
  }
  return requestId;
}

/**
 * A person's name, trimmed and with runs of spaces made single, or undefined
 * if there is none. Throws ActorError if it is too long or has control characters.
 */
export function normaliseName(name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  const tidied = name.trim().replace(/\s+/g, " ");
  if (tidied === "") return undefined;
  if (tidied.length > MAX_NAME_LENGTH || CONTROL_CHARACTERS.test(tidied)) {
    throw new ActorError("the actor's name is not valid");
  }
  return tidied;
}

function actor(email: string, requestId: string | undefined, name?: string): Actor {
  const checked = checkedRequestId(requestId);
  return {
    email,
    ...(name === undefined ? {} : { name }),
    ...(checked === undefined ? {} : { requestId: checked }),
  };
}

/**
 * The actor for an editor. The email is trimmed and lower-cased, and the name
 * tidied (see normaliseName). Throws ActorError if the email isn't an email
 * address, is too long for the audit log, or claims to be a system actor, or
 * if the name isn't valid.
 */
export function createActor(input: ActorInput): Actor {
  const email = input.email.trim().toLowerCase();
  if (email.startsWith(SYSTEM_PREFIX)) {
    throw new ActorError("an editor's email address can't be a system actor");
  }
  if (!isEditorEmail(email)) {
    throw new ActorError("the actor's email address is missing or not valid");
  }
  return actor(email, input.requestId, normaliseName(input.name));
}

/** The actor for a change made by the system itself, such as the data migration. */
export function systemActor(
  name: SystemActorName,
  options: { readonly requestId?: string | undefined } = {},
): Actor {
  return actor(SYSTEM_ACTORS[name], options.requestId);
}

/**
 * Checks an actor before a write, in case it was built without createActor.
 * Accepts an editor's email address or a known system actor.
 */
export function assertValidActor(value: Actor): void {
  const isEditor = isEditorEmail(value.email);
  if (!isEditor && !SYSTEM_ACTOR_EMAILS.has(value.email)) {
    throw new ActorError("the actor's email address is missing or not valid");
  }
  if (value.name !== undefined && (!isEditor || normaliseName(value.name) !== value.name)) {
    throw new ActorError("the actor's name is not valid");
  }
  checkedRequestId(value.requestId);
}
