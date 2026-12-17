import type { LastUpdated } from "../services/audit/audit-service.js";
import type { LastEditedViewModel } from "../view-models.js";

const SYSTEM_PREFIX = "system:";

const DATE = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "Europe/London",
});

/** "9 December 2026", in London. */
export function formatDate(at: Date): string {
  return DATE.format(at);
}

/**
 * The editor's name to show on read pages, or null when the change has no
 * name (the name is then the email, which isn't shown) or was made by the
 * system, such as the data migration.
 */
export function editorName(by: string, subject: string): string | null {
  return by !== subject && !by.includes("@") && !subject.startsWith(SYSTEM_PREFIX) ? by : null;
}

/** "Last edited by Jane Smith on 9 December 2026", or only the date when there's no name to show. */
export function presentLastEdited(last: LastUpdated | undefined): LastEditedViewModel | null {
  if (last === undefined) return null;
  const date = formatDate(last.at);
  const name = editorName(last.by, last.subject);
  return { text: name === null ? `Last edited on ${date}` : `Last edited by ${name} on ${date}` };
}
