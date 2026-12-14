import { z } from "zod";
import {
  MIGRATION_STATUSES,
  TOOL_KINDS,
  instanceFields,
  productTeamServiceFields,
  toolFields,
  vendorFields,
} from "../validation/catalogue.js";

// What can be edited in the browser, and the form for each kind of record.
// This is configuration only: the form parser, the edit service and the
// templates all read it, so adding a kind of record means adding an entry
// here (and a repository, if it has none yet), not new code.

/** The repositories the editing pages read and write. */
export type EditEntityKey = "tools" | "instances" | "vendors" | "services";

export type EditRepositoryName = "tools" | "instances" | "vendors" | "productTeamServices";

interface FieldBase {
  /** The field's name in the form, and the record's column. */
  readonly name: string;
  readonly label: string;
  readonly hint?: string;
  /** What the value must be once read from the form, checked with the shared schemas. */
  readonly schema: z.ZodType;
}

/** A single line of text. Blank means "not set" unless the field is required. */
interface TextField extends FieldBase {
  readonly kind: "text";
  readonly required?: boolean;
  /** Characters allowed. The default suits any single line. */
  readonly maxLength?: number;
  /** "url" for a web address, which gets its own wording when it isn't valid. */
  readonly format?: "url";
  /** The width of the input. */
  readonly width?: "full" | "two-thirds";
}

/** Several lines of plain text, trimmed. */
interface TextareaField extends FieldBase {
  readonly kind: "textarea";
  readonly required?: boolean;
  readonly rows?: number;
}

/** The record's address-safe identifier. It can be set when the record is added, never changed. */
interface SlugField extends FieldBase {
  readonly kind: "slug";
}

interface SelectField extends FieldBase {
  readonly kind: "select";
  readonly required?: boolean;
  readonly options: readonly { readonly value: string; readonly text: string }[];
  /** What a new record starts with. */
  readonly defaultValue?: string;
}

/** One record of another kind, chosen from a list. */
interface ChoiceField extends FieldBase {
  readonly kind: "choice";
  readonly required?: boolean;
  /** The kind of record to choose from. */
  readonly source: EditEntityKey;
}

interface CheckboxField extends FieldBase {
  readonly kind: "checkbox";
}

/** A calendar date typed as YYYY-MM-DD. */
interface DateField extends FieldBase {
  readonly kind: "date";
}

/** A whole number. */
interface IntegerField extends FieldBase {
  readonly kind: "integer";
}

/** One value per line. */
interface LinesField extends FieldBase {
  readonly kind: "lines";
}

export type EditField =
  | TextField
  | TextareaField
  | SlugField
  | SelectField
  | ChoiceField
  | CheckboxField
  | DateField
  | IntegerField
  | LinesField;

export interface EditEntity {
  /** For example "vendor", in "Add a vendor". */
  readonly singular: string;
  /** For example "Vendors", the heading of the list and the link to it. */
  readonly plural: string;
  /** Said under the link on the index page. */
  readonly description: string;
  readonly repository: EditRepositoryName;
  /** The column shown as the record's name. */
  readonly titleField: "name" | "title";
  /** Copy the slug into the `key` column when a record is added (records addressed by both). */
  readonly keyFromSlug?: boolean;
  readonly fields: readonly EditField[];
  /** Rules that depend on several fields, run once each field is valid on its own. */
  readonly check?: (values: EditValues) => readonly { field: string; message: string }[];
}

function options<T extends string>(
  values: readonly T[],
  text: Readonly<Record<T, string>>,
): { value: T; text: string }[] {
  return values.map((value) => ({ value, text: text[value] }));
}

const MIGRATION_STATUS_OPTIONS = options(MIGRATION_STATUSES, {
  not_started: "Not started",
  in_progress: "In progress",
  complete: "Complete",
  not_applicable: "Not applicable",
});

const TOOL_KIND_OPTIONS = options(TOOL_KINDS, {
  engineering: "Engineering",
  business: "Business",
});

const DATE_HINT = "Use the format YYYY-MM-DD, for example 2026-07-15.";
const URL_HINT = "Start with https:// or http://.";
const SLUG_HINT =
  "Lower-case words separated by hyphens, for example “device-rules”. It forms the address and can’t be changed later.";

export const EDIT_ENTITIES = {
  tools: {
    singular: "tool",
    plural: "Tools",
    description: "Software used across GDS.",
    repository: "tools",
    titleField: "name",
    keyFromSlug: true,
    fields: [
      { kind: "slug", name: "slug", label: "Slug", hint: SLUG_HINT, schema: toolFields.slug },
      { kind: "text", name: "name", label: "Name", required: true, schema: toolFields.name },
      {
        kind: "textarea",
        name: "description",
        label: "Description",
        schema: toolFields.description,
      },
      {
        kind: "select",
        name: "engineeringOrBusinessTool",
        label: "Kind of tool",
        options: TOOL_KIND_OPTIONS,
        schema: toolFields.engineeringOrBusinessTool,
      },
      {
        kind: "choice",
        name: "vendorId",
        label: "Vendor",
        source: "vendors",
        schema: z.number().int().positive().nullable(),
      },
    ],
  },
  instances: {
    singular: "instance",
    plural: "Instances",
    description: "A deployment, account or workspace of a tool.",
    repository: "instances",
    titleField: "name",
    keyFromSlug: true,
    fields: [
      { kind: "slug", name: "slug", label: "Slug", hint: SLUG_HINT, schema: instanceFields.slug },
      { kind: "text", name: "name", label: "Name", required: true, schema: instanceFields.name },
      {
        kind: "choice",
        name: "toolId",
        label: "Tool",
        required: true,
        source: "tools",
        schema: z.number().int().positive(),
      },
      {
        kind: "text",
        name: "url",
        label: "Web address",
        hint: URL_HINT,
        format: "url",
        width: "two-thirds",
        schema: instanceFields.url,
      },
      {
        kind: "textarea",
        name: "description",
        label: "Description",
        schema: instanceFields.description,
      },
      {
        kind: "textarea",
        name: "gettingAccess",
        label: "Getting access",
        schema: instanceFields.gettingAccess,
      },
      {
        kind: "textarea",
        name: "management",
        label: "Management",
        schema: instanceFields.management,
      },
      {
        kind: "textarea",
        name: "authentication",
        label: "Authentication",
        schema: instanceFields.authentication,
      },
      {
        kind: "textarea",
        name: "userProvisioning",
        label: "User provisioning",
        schema: instanceFields.userProvisioning,
      },
      { kind: "textarea", name: "support", label: "Support", schema: instanceFields.support },
      {
        kind: "textarea",
        name: "escalationContact",
        label: "Escalation contact",
        schema: instanceFields.escalationContact,
      },
      {
        kind: "checkbox",
        name: "supportedByGdsSoftwareServiceDesk",
        label: "Supported by the GDS software service desk",
        schema: instanceFields.supportedByGdsSoftwareServiceDesk,
      },
      {
        kind: "checkbox",
        name: "notInUse",
        label: "Not in use",
        schema: instanceFields.notInUse,
      },
      {
        kind: "checkbox",
        name: "isPlaceholder",
        label: "Placeholder for the tool’s own settings",
        schema: instanceFields.isPlaceholder,
      },
      {
        kind: "select",
        name: "migrationStatus",
        label: "Migration status",
        required: true,
        options: MIGRATION_STATUS_OPTIONS,
        defaultValue: "not_started",
        schema: instanceFields.migrationStatus,
      },
      {
        kind: "date",
        name: "migrationDate",
        label: "Migration date",
        hint: DATE_HINT,
        schema: instanceFields.migrationDate,
      },
      {
        kind: "date",
        name: "lastReviewedAt",
        label: "Last reviewed",
        hint: DATE_HINT,
        schema: instanceFields.lastReviewedAt,
      },
    ],
  },
  vendors: {
    singular: "vendor",
    plural: "Vendors",
    description: "The companies that make the tools.",
    repository: "vendors",
    titleField: "name",
    fields: [
      { kind: "slug", name: "slug", label: "Slug", hint: SLUG_HINT, schema: vendorFields.slug },
      { kind: "text", name: "name", label: "Name", required: true, schema: vendorFields.name },
      {
        kind: "textarea",
        name: "description",
        label: "Description",
        schema: vendorFields.description,
      },
      {
        kind: "text",
        name: "url",
        label: "Web address",
        hint: URL_HINT,
        format: "url",
        width: "two-thirds",
        schema: vendorFields.url,
      },
      {
        kind: "textarea",
        name: "supportContact",
        label: "Support contact",
        schema: vendorFields.supportContact,
      },
      {
        kind: "textarea",
        name: "dataProtectionContact",
        label: "Data protection contact",
        schema: vendorFields.dataProtectionContact,
      },
    ],
  },
  services: {
    singular: "service",
    plural: "Services",
    description: "Products, teams and services.",
    repository: "productTeamServices",
    titleField: "name",
    keyFromSlug: true,
    fields: [
      {
        kind: "slug",
        name: "slug",
        label: "Slug",
        hint: SLUG_HINT,
        schema: productTeamServiceFields.slug,
      },
      {
        kind: "text",
        name: "name",
        label: "Name",
        required: true,
        schema: productTeamServiceFields.name,
      },
      {
        kind: "textarea",
        name: "purpose",
        label: "Purpose",
        hint: "What it does.",
        schema: productTeamServiceFields.purpose,
      },
      {
        kind: "text",
        name: "url",
        label: "Web address",
        hint: URL_HINT,
        format: "url",
        width: "two-thirds",
        schema: productTeamServiceFields.url,
      },
      {
        kind: "text",
        name: "slackChannel",
        label: "Slack channel web address",
        hint: URL_HINT,
        format: "url",
        width: "two-thirds",
        schema: productTeamServiceFields.slackChannel,
      },
      {
        kind: "text",
        name: "slackChannelName",
        label: "Slack channel name",
        schema: productTeamServiceFields.slackChannelName,
      },
      {
        kind: "text",
        name: "teamEmailAddress",
        label: "Team email address",
        schema: productTeamServiceFields.teamEmailAddress,
      },
      {
        kind: "lines",
        name: "ghOrgs",
        label: "GitHub organisations",
        hint: "Enter one name on each line.",
        schema: productTeamServiceFields.ghOrgs,
      },
      {
        kind: "textarea",
        name: "escalationContact",
        label: "Escalation contact",
        schema: productTeamServiceFields.escalationContact,
      },
      {
        kind: "date",
        name: "lastReviewedAt",
        label: "Last reviewed",
        hint: DATE_HINT,
        schema: productTeamServiceFields.lastReviewedAt,
      },
      {
        kind: "integer",
        name: "weight",
        label: "Weight",
        hint: "A whole number. Lower numbers are listed first.",
        schema: productTeamServiceFields.weight,
      },
    ],
  },
} as const satisfies Record<EditEntityKey, EditEntity>;

/** What a form field holds: text, a record's id, a tick box, one value per line, or nothing. */
export type EditValue = string | number | boolean | readonly string[] | null;

/** A record's values, or the values to save, keyed by form field name. */
export type EditValues = Readonly<Record<string, EditValue>>;

/** The kinds of record that can be edited, in the order they are listed. */
export const EDIT_ENTITY_KEYS = Object.keys(EDIT_ENTITIES) as readonly EditEntityKey[];

/** The kind of record for a route's `:entity`, if it is one that can be edited. */
export function editEntityFrom(value: unknown): EditEntityKey | undefined {
  return typeof value === "string" && Object.hasOwn(EDIT_ENTITIES, value)
    ? (value as EditEntityKey)
    : undefined;
}
