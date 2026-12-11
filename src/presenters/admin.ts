import type { UserRecord, UserRole } from "../repositories/index.js";
import { USER_ROLES } from "../repositories/index.js";
import type { MemberProblem } from "../services/admin/member-admin-service.js";
import { EDIT_PATH, MEMBERS_PATH } from "../site-map.js";
import type {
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
}

export function presentMembers({
  members,
  viewerEmail,
  saved,
  problems = [],
  submitted = {},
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
