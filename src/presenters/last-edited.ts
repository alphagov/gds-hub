import type { LastUpdated } from "../services/audit/audit-service.js";
import type { LastEditedViewModel } from "../view-models.js";

const SYSTEM_PREFIX = "system:";

const DATE = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "Europe/London",
});

/**
 * "Last edited by Jane Smith on 9 December 2026", or only the date when the
 * change has no name (the name is then the email, which isn't shown on read
 * pages) or was made by the system, such as the data migration.
 */
export function presentLastEdited(last: LastUpdated | undefined): LastEditedViewModel | null {
  if (last === undefined) return null;
  const date = DATE.format(last.at);
  const named = last.by !== last.subject && !last.subject.startsWith(SYSTEM_PREFIX);
  return {
    text: named ? `Last edited by ${last.by} on ${date}` : `Last edited on ${date}`,
  };
}
