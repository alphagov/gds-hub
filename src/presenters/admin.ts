import type { AuditAction, AuditEntry, UserRecord, UserRole } from "../repositories/index.js";
import { USER_ROLES } from "../repositories/index.js";
import type { MemberProblem } from "../services/admin/member-admin-service.js";
import { AUDIT_LOG_PATH, EDIT_PATH, MEMBERS_PATH } from "../site-map.js";
import type {
  AuditEntryViewModel,
  AuditLogViewModel,
  Breadcrumb,
  ChangeRoleViewModel,
  ErrorSummaryItem,
  MemberRowViewModel,
  MembersViewModel,
  RemoveMemberViewModel,
} from "../view-models.js";
import { HOME_BREADCRUMB } from "./format.js";

// Builds the view models for the members pages. Every value is plain text for
// the templates to escape.

export const memberPaths = {
  list: MEMBERS_PATH,
  changeRole: (id: number) => `${MEMBERS_PATH}/${String(id)}/role`,
  remove: (id: number) => `${MEMBERS_PATH}/${String(id)}/remove`,
};

export const ROLE_LABELS: Readonly<Record<UserRole, string>> = {
  viewer: "Viewer",
  editor: "Editor",
  admin: "Admin",
};

const ROLE_HINTS: Readonly<Record<UserRole, string>> = {
  viewer: "Can read the Hub, but not change it. The same as not being a member.",
  editor: "Can add, change and delete records.",
  admin: "Can edit, and manage who has access.",
};

/** What a change did, as the `saved` query parameter says after a redirect. */
const SAVED_MESSAGES = {
  added: "The member was added.",
  changed: "The role was changed.",
  removed: "The member was removed.",
} as const;

export type MemberSavedResult = keyof typeof SAVED_MESSAGES;

/** The `saved` query value, if it is one the page reports. Anything else is ignored. */
export function memberSavedResultFrom(value: unknown): MemberSavedResult | undefined {
  return (Object.keys(SAVED_MESSAGES) as MemberSavedResult[]).find((result) => result === value);
}

/** What each problem says, and the field it is about, if any. */
const PROBLEMS: Readonly<
  Record<Exclude<MemberProblem, "not_admin" | "not_found">, ErrorSummaryItem>
> = {
  invalid_email: {
    text: "Enter an email address in the correct format, like name@example.com",
    href: "#email",
  },
  invalid_name: {
    text: "Name must be 255 characters or fewer",
    href: "#name",
  },
  invalid_role: { text: "Select a role", href: "#role" },
  duplicate: {
    text: "This person is already a member. Change their role instead.",
    href: "#email",
  },
  self: { text: "You cannot change your own role or remove yourself. Ask another admin to do it." },
  last_admin: {
    text: "The Hub must always have an admin. Make someone else an admin first.",
  },
};

export type ShownMemberProblem = keyof typeof PROBLEMS;

const EDIT_BREADCRUMB: Breadcrumb = { text: "Edit", href: EDIT_PATH };
const MEMBERS_BREADCRUMB: Breadcrumb = { text: "Members", href: MEMBERS_PATH };

function errorFor(problems: readonly ShownMemberProblem[], field: string) {
  const problem = problems.map((key) => PROBLEMS[key]).find((item) => item.href === `#${field}`);
  return problem === undefined ? {} : { errorMessage: { text: problem.text } };
}

function roleRadios(
  selected: string | undefined,
  problems: readonly ShownMemberProblem[],
  legend: string,
): Record<string, unknown> {
  return {
    idPrefix: "role",
    name: "role",
    fieldset: { legend: { text: legend, classes: "govuk-fieldset__legend--s" } },
    items: USER_ROLES.map((role) => ({
      value: role,
      text: ROLE_LABELS[role],
      hint: { text: ROLE_HINTS[role] },
      checked: role === selected,
    })),
    ...errorFor(problems, "role"),
  };
}

function memberName(member: UserRecord): string {
  return member.displayName ?? member.email;
}

/** What an admin typed in the form to add someone, shown again after a problem. */
export interface SubmittedMember {
  readonly email?: string;
  readonly name?: string;
  readonly role?: string;
}

export interface MembersInput {
  readonly members: readonly UserRecord[];
  /** The email of the admin looking at the page. */
  readonly viewerEmail: string;
  readonly saved?: MemberSavedResult | undefined;
  readonly problems?: readonly ShownMemberProblem[];
  readonly submitted?: SubmittedMember;
  /** Whether to link to the audit log. */
  readonly hasAuditLog?: boolean;
}

export function presentMembers({
  members,
  viewerEmail,
  saved,
  problems = [],
  submitted = {},
  hasAuditLog = false,
}: MembersInput): MembersViewModel {
  const rows: MemberRowViewModel[] = members.map((member) => ({
    email: member.email,
    name: member.displayName ?? "Not recorded",
    role: ROLE_LABELS[member.role],
    isYou: member.email === viewerEmail,
    changeRole: { text: "Change role", href: memberPaths.changeRole(member.id) },
    remove: { text: "Remove", href: memberPaths.remove(member.id) },
  }));
  return {
    title: "Members",
    breadcrumbs: [HOME_BREADCRUMB, EDIT_BREADCRUMB],
    description:
      "Editors and admins can change the Hub. Anyone who is not a member can read it, but not change it.",
    hasError: problems.length > 0,
    success: saved === undefined ? null : SAVED_MESSAGES[saved],
    errors: problems.map((key) => PROBLEMS[key]),
    members: rows,
    emptyText: "There are no members yet.",
    action: memberPaths.list,
    email: {
      id: "email",
      name: "email",
      type: "email",
      autocomplete: "off",
      spellcheck: false,
      label: { text: "Email address", classes: "govuk-label--s" },
      hint: { text: "Their Google account email address" },
      value: submitted.email ?? "",
      classes: "govuk-!-width-two-thirds",
      ...errorFor(problems, "email"),
    },
    name: {
      id: "name",
      name: "name",
      autocomplete: "off",
      label: { text: "Name (optional)", classes: "govuk-label--s" },
      hint: { text: "Updated from their Google account when they next sign in" },
      value: submitted.name ?? "",
      classes: "govuk-!-width-two-thirds",
      ...errorFor(problems, "name"),
    },
    role: roleRadios(submitted.role ?? "editor", problems, "Role"),
    auditLog: hasAuditLog ? { text: "View the audit log", href: AUDIT_LOG_PATH } : null,
  };
}

export function presentChangeRole(
  member: UserRecord,
  problems: readonly ShownMemberProblem[] = [],
  selected: string = member.role,
): ChangeRoleViewModel {
  const name = memberName(member);
  return {
    title: `Change the role for ${name}`,
    caption: member.displayName === null ? null : member.email,
    breadcrumbs: [HOME_BREADCRUMB, EDIT_BREADCRUMB, MEMBERS_BREADCRUMB],
    hasError: problems.length > 0,
    errors: problems.map((key) => PROBLEMS[key]),
    action: memberPaths.changeRole(member.id),
    role: roleRadios(selected, problems, "Role"),
    cancel: { text: "Cancel", href: memberPaths.list },
  };
}

export function presentRemoveMember(
  member: UserRecord,
  problems: readonly ShownMemberProblem[] = [],
): RemoveMemberViewModel {
  const name = memberName(member);
  return {
    title: `Remove ${name}`,
    caption: member.displayName === null ? null : member.email,
    breadcrumbs: [HOME_BREADCRUMB, EDIT_BREADCRUMB, MEMBERS_BREADCRUMB],
    hasError: problems.length > 0,
    errors: problems.map((key) => PROBLEMS[key]),
    action: memberPaths.remove(member.id),
    cancel: { text: "Cancel", href: memberPaths.list },
  };
}

// The audit log pages. Values come from the database's jsonb copies of each
// record, so everything is turned into plain text for the templates to escape.

export const auditPaths = {
  list: AUDIT_LOG_PATH,
  page: (page: number) => (page === 1 ? AUDIT_LOG_PATH : `${AUDIT_LOG_PATH}?page=${String(page)}`),
  entry: (id: number) => `${AUDIT_LOG_PATH}/${String(id)}`,
};

const ACTION_LABELS: Readonly<Record<AuditAction, string>> = {
  create: "Created",
  update: "Changed",
  delete: "Deleted",
  publish: "Published",
  unpublish: "Unpublished",
};

const WHEN = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "Europe/London",
});

const AUDIT_LOG_BREADCRUMB: Breadcrumb = { text: "Audit log", href: AUDIT_LOG_PATH };

/** "product_team_service" or "bodyMarkdown" as "Product team service" or "Body markdown". */
function label(name: string): string {
  const words = name
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replaceAll("_", " ")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What people call the record: its title, name, email, slug or key, else its id. */
function recordName(entry: AuditEntry): string {
  const values = entry.after ?? entry.before ?? {};
  const name = ["title", "name", "email", "slug", "key"]
    .map((key) => values[key])
    .find((value) => typeof value === "string" && value.trim() !== "");
  return typeof name === "string" ? name : `#${String(entry.entityId)}`;
}

function recordOf(entry: AuditEntry): string {
  return `${label(entry.entityType)}: ${recordName(entry)}`;
}

/** A stored value as text. Lists and objects are shown as JSON. */
function valueText(value: unknown): string {
  if (value === null || value === undefined || value === "") return "None";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

/**
 * One page of the audit log. `entries` holds up to one more than a page, so
 * the extra entry only says there is a next page.
 */
export function presentAuditLog(
  entries: readonly AuditEntry[],
  page: number,
  pageSize: number,
): AuditLogViewModel {
  const hasNext = entries.length > pageSize;
  return {
    title: "Audit log",
    breadcrumbs: [HOME_BREADCRUMB, EDIT_BREADCRUMB, MEMBERS_BREADCRUMB],
    rows: entries.slice(0, pageSize).map((entry) => ({
      when: WHEN.format(entry.createdAt),
      record: recordOf(entry),
      action: ACTION_LABELS[entry.action],
      by: entry.actorName,
      link: { text: "View change", href: auditPaths.entry(entry.id) },
    })),
    emptyText: "No changes have been recorded.",
    pagination:
      page > 1 || hasNext
        ? {
            items: [],
            ...(page > 1 ? { previous: { href: auditPaths.page(page - 1) } } : {}),
            ...(hasNext ? { next: { href: auditPaths.page(page + 1) } } : {}),
          }
        : null,
  };
}

export function presentAuditEntry(entry: AuditEntry): AuditEntryViewModel {
  const row = (key: string, text: string) => ({ key: { text: key }, value: { text } });
  return {
    title: recordOf(entry),
    caption: ACTION_LABELS[entry.action],
    breadcrumbs: [HOME_BREADCRUMB, EDIT_BREADCRUMB, MEMBERS_BREADCRUMB, AUDIT_LOG_BREADCRUMB],
    summary: [
      row("When", WHEN.format(entry.createdAt)),
      row("By", entry.actorName),
      row("Email or system", entry.actorSubject),
      row("Summary", entry.changeSummary ?? "None"),
    ],
    fields: entry.changedFields.map((field) => [
      label(field),
      entry.before === null ? "None" : valueText(entry.before[field]),
      entry.after === null ? "None" : valueText(entry.after[field]),
    ]),
    back: { text: "Back to the audit log", href: AUDIT_LOG_PATH },
  };
}
