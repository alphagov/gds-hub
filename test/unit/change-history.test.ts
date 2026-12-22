import { describe, expect, it } from "vitest";
import { presentChangeHistory } from "../../src/presenters/change-history.js";
import type { AuditEntry } from "../../src/repositories/index.js";

const AT = new Date("2026-12-09T15:30:00Z");

function entry(overrides: Partial<AuditEntry>): AuditEntry {
  return {
    id: 1,
    entityType: "instance",
    entityId: 1,
    action: "update",
    before: {},
    after: {},
    changedFields: [],
    actorName: "Jane Smith",
    actorSubject: "jane.smith@example.com",
    requestId: null,
    changeSummary: null,
    createdAt: AT,
    ...overrides,
  };
}

describe("presentChangeHistory", () => {
  it("gives nothing for a record with no recorded change", () => {
    expect(presentChangeHistory("tool", [])).toBeNull();
  });

  it("shows the old and new value of each changed field, with the form's label", () => {
    const history = presentChangeHistory("instance", [
      entry({
        before: {
          name: "Old name",
          notInUse: false,
          migrationStatus: "not_started",
          lastReviewedAt: null,
        },
        after: {
          name: "New name",
          notInUse: true,
          migrationStatus: "complete",
          lastReviewedAt: "2026-07-15",
        },
        changedFields: ["name", "notInUse", "migrationStatus", "lastReviewedAt", "updatedAt"],
      }),
    ]);

    expect(history?.changes[0]?.rows.map((row) => row.map((cell) => cell.text))).toEqual([
      ["Name", "Old name", "New name"],
      ["Not in use", "No", "Yes"],
      ["Migration status", "Not started", "Complete"],
      ["Last reviewed", "Not set", "15 July 2026"],
    ]);
  });

  it("says who made each change and when, in London time", () => {
    const history = presentChangeHistory("tool", [entry({}), entry({ action: "create" })]);

    expect(history?.changes.map((change) => change.heading)).toEqual([
      "Updated by Jane Smith on 9 December 2026 at 3:30pm",
      "Created by Jane Smith on 9 December 2026 at 3:30pm",
    ]);
    expect(history?.changes[1]?.rows).toEqual([]);
  });

  it("never shows an email or a system actor", () => {
    const history = presentChangeHistory("tool", [
      entry({ actorName: "jane.smith@example.com" }),
      entry({ actorName: "Data migration", actorSubject: "system:data_migration" }),
    ]);

    expect(history?.changes.map((change) => change.heading)).toEqual([
      "Updated on 9 December 2026 at 3:30pm",
      "Updated on 9 December 2026 at 3:30pm",
    ]);
  });

  it("shows only fields an editor can edit", () => {
    const history = presentChangeHistory("instance", [
      entry({
        before: { name: "Old", extraAttributes: { a: 1 } },
        after: { name: "New", extraAttributes: { a: 2 } },
        changedFields: ["name", "extraAttributes"],
      }),
    ]);
    const pageHistory = presentChangeHistory("page", [
      entry({ before: { title: "Old" }, after: { title: "New" }, changedFields: ["title"] }),
    ]);

    expect(history?.changes[0]?.rows.map((row) => row[0].text)).toEqual(["Name"]);
    expect(pageHistory?.changes[0]?.rows).toEqual([]);
  });
});
