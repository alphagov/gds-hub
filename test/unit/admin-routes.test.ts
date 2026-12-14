import * as cheerio from "cheerio";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import type { EditorIdentityProvider } from "../../src/editing/editor-identity.js";
import { createPreviewSigner } from "../../src/editing/preview-signing.js";
import { createTestModeIdentity } from "../../src/editing/test-mode.js";
import { silentLogger } from "../../src/lib/logger.js";
import type { UserRecord, UserRole } from "../../src/repositories/index.js";
import type {
  MemberAdminService,
  MemberProblem,
  MemberResult,
} from "../../src/services/admin/member-admin-service.js";
import { createActor } from "../../src/services/audit/actor.js";
import { fakeCatalogue } from "./catalogue-fixtures.js";
import { fakeContent } from "./content-fixtures.js";
import { fakeEditService } from "./editing/edit-fixtures.js";
import { noRedirects, startApp, testConfig, type RunningApp } from "./helpers.js";
import { noSearch } from "./search-fixtures.js";

vi.setConfig({ testTimeout: 30_000 });

const ADMIN_EMAIL = "avery.admin@example.com";
const CREATED = new Date("2026-12-01T10:00:00Z");

function member(
  id: number,
  email: string,
  role: UserRole,
  displayName: string | null = null,
): UserRecord {
  return { id, email, displayName, role, createdAt: CREATED, updatedAt: CREATED };
}

const people: UserRecord[] = [
  member(1, ADMIN_EMAIL, "admin", "Avery Admin"),
  member(2, "eden.editor@example.com", "editor", "Eden Editor"),
  member(3, "val.viewer@example.com", "viewer"),
];

/** Who the fake identity says is asking. undefined is nobody signed in. */
let signedInAs: UserRole | undefined = "admin";
/** What the next write to the fake service gives. */
let nextResult: MemberResult | undefined;
const calls: { method: string; args: unknown[] }[] = [];

const identity: EditorIdentityProvider = {
  identify: () =>
    Promise.resolve(
      signedInAs === undefined
        ? undefined
        : { actor: createActor({ email: ADMIN_EMAIL }), verified: true, role: signedInAs },
    ),
};

function write(method: string, ...args: unknown[]): Promise<MemberResult> {
  calls.push({ method, args });
  return Promise.resolve(nextResult ?? { ok: true, member: people[1] as UserRecord });
}

const members: MemberAdminService = {
  list: () => Promise.resolve(people),
  find: (id) => Promise.resolve(people.find((person) => person.id === id)),
  add: (input, actor) => write("add", input, actor),
  changeRole: (id, role, actor) => write("changeRole", id, role, actor),
  remove: (id, actor) => write("remove", id, actor),
};

function refused(problem: MemberProblem): MemberResult {
  return { ok: false, problem };
}

let running: RunningApp;
let testMode: RunningApp;

function app(provider: EditorIdentityProvider) {
  return createApp({
    config: testConfig,
    logger: silentLogger,
    catalogue: fakeCatalogue(),
    content: fakeContent(),
    search: noSearch,
    redirects: noRedirects,
    editing: {
      identity: provider,
      service: fakeEditService(),
      previewSigner: createPreviewSigner({ secret: "admin-route-test-secret-".padEnd(40, "x") }),
      members,
    },
  });
}

beforeAll(async () => {
  running = await startApp(app(identity));
  testMode = await startApp(app(createTestModeIdentity()));
});

afterAll(async () => {
  await running.close();
  await testMode.close();
});

beforeEach(() => {
  signedInAs = "admin";
  nextResult = undefined;
  calls.length = 0;
});

function get(path: string, base = running): Promise<Response> {
  return fetch(`${base.baseUrl}${path}`, { redirect: "manual" });
}

function post(path: string, body: Record<string, string>): Promise<Response> {
  return fetch(`${running.baseUrl}${path}`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
}

function page(html: string) {
  return cheerio.load(html);
}

describe("who can reach the members pages", () => {
  const paths = ["/admin/members", "/admin/members/2/role", "/admin/members/2/remove"];

  it.each(paths)("asks someone who isn't signed in to sign in at %s", async (path) => {
    signedInAs = undefined;
    const response = await get(path);

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it.each(["viewer", "editor"] as const)(
    "refuses a %s, and tells them to ask an admin",
    async (role) => {
      signedInAs = role;
      const response = await get("/admin/members");

      expect(response.status).toBe(403);
      expect(await response.text()).toContain("Ask a GDS Hub admin");
    },
  );

  it("refuses a write from someone who isn't an admin, and changes nothing", async () => {
    signedInAs = "editor";
    const response = await post("/admin/members", { email: "new@example.com", role: "admin" });

    expect(response.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("refuses everyone in test mode, where nobody is verified", async () => {
    expect((await get("/admin/members", testMode)).status).toBe(403);
  });

  it("refuses a write sent from another site", async () => {
    const response = await fetch(`${running.baseUrl}/admin/members`, {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "sec-fetch-site": "cross-site",
      },
      body: "email=new%40example.com&role=admin",
    });

    expect(response.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("sends /admin to the members page", async () => {
    const response = await get("/admin");

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/admin/members");
  });
});

describe("the members page", () => {
  it("lists everyone with their name and role, and marks the admin using it", async () => {
    const response = await get("/admin/members");
    const $ = page(await response.text());

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const rows = $("tbody tr")
      .toArray()
      .map((row) =>
        $(row)
          .find("th, td")
          .toArray()
          .slice(0, 3)
          .map((cell) => $(cell).text().replace(/\s+/g, " ").trim()),
      );
    expect(rows).toEqual([
      [`${ADMIN_EMAIL} You`, "Avery Admin", "Admin"],
      ["eden.editor@example.com", "Eden Editor", "Editor"],
      ["val.viewer@example.com", "Not recorded", "Viewer"],
    ]);
    expect($('a[href="/admin/members/2/role"]').text()).toContain("Change role");
    expect($('a[href="/admin/members/2/remove"]').text()).toContain("Remove");
  });

  it("says what the last change did", async () => {
    const html = await (await get("/admin/members?saved=removed")).text();
    expect(html).toContain("The member was removed.");
  });

  it("escapes what it shows", async () => {
    // The email rule only refuses spaces and a missing @, so an address can hold markup.
    people.push(
      member(4, "<img src=x onerror=alert(1)>@example.com", "editor", "<script>alert(1)</script>"),
    );
    try {
      const html = await (await get("/admin/members")).text();
      expect(html).not.toContain("<script>alert(1)</script>");
      expect(html).not.toContain("<img src=x");
      expect(html).toContain("&lt;script&gt;");
      expect(html).toContain("&lt;img src=x");
    } finally {
      people.pop();
    }
  });
});

describe("adding a member", () => {
  it("adds them as the admin, then shows the list", async () => {
    const response = await post("/admin/members", {
      email: "new@example.com",
      name: "New Person",
      role: "editor",
    });

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/admin/members?saved=added");
    expect(calls).toEqual([
      {
        method: "add",
        args: [
          { email: "new@example.com", name: "New Person", role: "editor" },
          expect.objectContaining({ email: ADMIN_EMAIL }),
        ],
      },
    ]);
  });

  it("shows the form again with the problem and what was typed", async () => {
    nextResult = refused("invalid_email");
    const response = await post("/admin/members", { email: "not-an-email", role: "admin" });
    const $ = page(await response.text());

    expect(response.status).toBe(400);
    expect($("title").text()).toMatch(/^Error: /);
    expect($(".govuk-error-summary a[href='#email']").text()).toContain("Enter an email address");
    expect($("#email").val()).toBe("not-an-email");
    expect($("input[name=role][value=admin]").is(":checked")).toBe(true);
  });

  it("says when the person is already a member", async () => {
    nextResult = refused("duplicate");
    const html = await (
      await post("/admin/members", { email: ADMIN_EMAIL, role: "editor" })
    ).text();
    expect(html).toContain("This person is already a member");
  });
});

describe("changing a role", () => {
  it("shows the person's role chosen", async () => {
    const $ = page(await (await get("/admin/members/2/role")).text());

    expect($("h1").text()).toContain("Change the role for Eden Editor");
    expect($("input[name=role][value=editor]").is(":checked")).toBe(true);
  });

  it("changes it, then shows the list", async () => {
    const response = await post("/admin/members/2/role", { role: "admin" });

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/admin/members?saved=changed");
    expect(calls[0]).toMatchObject({
      method: "changeRole",
      args: [2, "admin", expect.objectContaining({ email: ADMIN_EMAIL })],
    });
  });

  it("says an admin can't change their own role", async () => {
    nextResult = refused("self");
    const response = await post("/admin/members/1/role", { role: "editor" });

    expect(response.status).toBe(409);
    expect(await response.text()).toContain("You cannot change your own role or remove yourself");
  });

  it("says the Hub must keep an admin", async () => {
    nextResult = refused("last_admin");
    const response = await post("/admin/members/1/role", { role: "editor" });

    expect(response.status).toBe(409);
    expect(await response.text()).toContain("The Hub must always have an admin");
  });

  it.each(["/admin/members/99/role", "/admin/members/abc/role", "/admin/members/0/role"])(
    "gives page not found for %s",
    async (path) => {
      expect((await get(path)).status).toBe(404);
    },
  );

  it("gives page not found when the member has gone", async () => {
    nextResult = refused("not_found");
    expect((await post("/admin/members/2/role", { role: "admin" })).status).toBe(404);
  });
  it("refuses an admin who lost the role while the request was under way", async () => {
    nextResult = refused("not_admin");
    const response = await post("/admin/members/2/role", { role: "admin" });

    expect(response.status).toBe(403);
    expect(await response.text()).toContain("you do not have permission to do this");
  });
});

describe("removing a member", () => {
  it("asks for confirmation first", async () => {
    const response = await get("/admin/members/2/remove");
    const $ = page(await response.text());

    expect(response.status).toBe(200);
    expect($("h1").text()).toContain("Remove Eden Editor");
    expect($("form[method=post]").attr("action")).toBe("/admin/members/2/remove");
    expect(calls).toEqual([]);
  });

  it("removes them, then shows the list", async () => {
    const response = await post("/admin/members/2/remove", {});

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/admin/members?saved=removed");
    expect(calls[0]).toMatchObject({
      method: "remove",
      args: [2, expect.objectContaining({ email: ADMIN_EMAIL })],
    });
  });

  it("says an admin can't remove themselves", async () => {
    nextResult = refused("self");
    const response = await post("/admin/members/1/remove", {});

    expect(response.status).toBe(409);
    expect(await response.text()).toContain("You cannot change your own role or remove yourself");
  });
});

describe("the link to the members page", () => {
  it("is on the editing index for an admin", async () => {
    const $ = page(await (await get("/edit")).text());
    expect($('a[href="/admin/members"]').text()).toBe("Manage members");
  });

  it("is not there for an editor", async () => {
    signedInAs = "editor";
    const $ = page(await (await get("/edit")).text());
    expect($('a[href="/admin/members"]')).toHaveLength(0);
  });
});
