import { EDIT_ENTITIES, type EditEntityKey, type EditField } from "../editing/entities.js";
import type { AuditEntry, SluggedEntityType } from "../repositories/index.js";
import type { ChangeHistoryViewModel, TableCell } from "../view-models.js";
import { editorName, formatDate } from "./last-edited.js";

/** The edit form for each kind of record, for its fields and labels. Pages have none. */
const FORMS: Partial<Record<SluggedEntityType, EditEntityKey>> = {
  tool: "tools",
  instance: "instances",
  vendor: "vendors",
  product_team_service: "services",
};

const TIME = new Intl.DateTimeFormat("en-GB", {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
  timeZone: "Europe/London",
});

const ACTIONS: Readonly<Record<AuditEntry["action"], string>> = {
  create: "Created",
  update: "Updated",
  delete: "Deleted",
  publish: "Published",
  unpublish: "Unpublished",
};

function formatValue(value: unknown, field: EditField): string {
  if (value === null || value === undefined || value === "") return "Not set";
  if (Array.isArray(value)) return value.length === 0 ? "Not set" : value.map(String).join(", ");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (field.kind === "select") {
    return field.options.find((option) => option.value === text)?.text ?? text;
  }
  // shortcut: linked records are stored by id only, so show the id; look up names if editors ask.
  if (field.kind === "choice") return `Record ${text}`;
  if (field.kind === "date") return formatDate(new Date(text));
  return text;
}

/**
 * Field, before and after, for each changed field an editor can edit. Only
 * those: the audit entry holds the whole row, including columns read pages
 * never show.
 */
function changedRows(
  entry: AuditEntry,
  fields: readonly EditField[],
): (readonly [TableCell, TableCell, TableCell])[] {
  return fields
    .filter((field) => entry.changedFields.includes(field.name))
    .map(
      (field) =>
        [
          { text: field.label },
          { text: formatValue(entry.before?.[field.name], field) },
          { text: formatValue(entry.after?.[field.name], field) },
        ] as const,
    );
}

/**
 * Each change to a record, newest first: what was done, by whom and when,
 * and for an update the old and new value of each field it changed.
 */
export function presentChangeHistory(
  entityType: SluggedEntityType,
  entries: readonly AuditEntry[],
): ChangeHistoryViewModel | null {
  if (entries.length === 0) return null;
  const form = FORMS[entityType];
  const fields = form === undefined ? [] : EDIT_ENTITIES[form].fields;
  return {
    changes: entries.map((entry) => {
      const name = editorName(entry.actorName, entry.actorSubject);
      const when = `on ${formatDate(entry.createdAt)} at ${TIME.format(entry.createdAt).replace(/\s/g, "").toLowerCase()}`;
      return {
        heading: `${ACTIONS[entry.action]} ${name === null ? "" : `by ${name} `}${when}`,
        rows: entry.action === "update" ? changedRows(entry, fields) : [],
      };
    }),
  };
}
