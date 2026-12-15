import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { SEED_PEOPLE, signInAs, type Person } from "./support/tokens.js";

// These tests run against the app with sign-in switched on (EDIT_MODE=jwt in
// playwright.config.ts), using the people in the synthetic seed. Each sign-in
// is a HUB_SESSION cookie signed with a key made for this run. Records and people
// the tests add have names unique to the project and run, so reruns and the
// with-JavaScript and without-JavaScript runs don't clash.

let counter = 0;

function unique(prefix: string): string {
  counter += 1;
  const project = test.info().project.name.replace(/[^a-z]/g, "");
  return `${prefix}-${project}-${Date.now().toString(36)}-${counter}`;
}

async function signIn(context: BrowserContext, person: Person): Promise<void> {
  await signInAs(context, test.info().project.use.baseURL ?? "", person);
}

function memberRow(page: Page, email: string): Locator {
  return page.getByRole("row").filter({ hasText: email });
}

test("a sign-in that fails asks you to sign in again", async ({ page }) => {
  const response = await page.goto("/sign-in/callback");

  expect(response?.status()).toBe(401);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("You need to sign in");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
});

/** Records each time the browser is sent to sign in. */
function countSignIns(page: Page): string[] {
  const signIns: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/sign-in") signIns.push(request.url());
  });
  return signIns;
}

test("an editor who signed in over 3 hours ago has to sign in again", async ({ page, context }) => {
  await signInAs(context, test.info().project.use.baseURL ?? "", SEED_PEOPLE.editor, 3 * 3600 + 60);
  const signIns = countSignIns(page);

  await page.goto("/edit");

  expect(signIns).toHaveLength(1);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Edit the Hub");
});

test("a reader who signed in 7 hours ago can still read the Hub", async ({ page, context }) => {
  await signInAs(context, test.info().project.use.baseURL ?? "", SEED_PEOPLE.viewer, 7 * 3600);
  const signIns = countSignIns(page);

  const response = await page.goto("/");

  expect(response?.status()).toBe(200);
  expect(signIns).toHaveLength(0);
});

test("a viewer is told to ask an admin for access", async ({ page, context }) => {
  await signIn(context, SEED_PEOPLE.viewer);

  const response = await page.goto("/edit");

  expect(response?.status()).toBe(403);
  await expect(page.getByText("Ask a GDS Hub admin to give you access.")).toBeVisible();
});

test("an editor can edit but cannot see manage members", async ({ page, context }) => {
  await signIn(context, SEED_PEOPLE.editor);

  await page.goto("/edit");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Edit the Hub");
  await expect(page.getByText(/test mode/i)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Manage members" })).toHaveCount(0);

  const response = await page.goto("/admin/members");
  expect(response?.status()).toBe(403);
});

test("an admin adds an editor, who can then edit", async ({ page, context }) => {
  const email = `${unique("new-editor")}@example.com`;
  await signIn(context, SEED_PEOPLE.admin);

  await page.goto("/edit");
  await page.getByRole("link", { name: "Manage members" }).click();
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Name (optional)").fill("New Editor");
  await page.getByRole("radio", { name: "Editor" }).check();
  await page.getByRole("button", { name: "Add member" }).click();

  await expect(page.getByText("The member was added.")).toBeVisible();
  await expect(memberRow(page, email)).toContainText("Editor");

  await signIn(context, { email, name: "New Editor" });
  const response = await page.goto("/edit");
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Edit the Hub");
});

test("an admin removes an editor, who then cannot edit", async ({ page, context }) => {
  const email = `${unique("leaver")}@example.com`;
  await signIn(context, SEED_PEOPLE.admin);
  await page.goto("/admin/members");
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("radio", { name: "Editor" }).check();
  await page.getByRole("button", { name: "Add member" }).click();

  await memberRow(page, email)
    .getByRole("link", { name: /Remove/ })
    .click();
  await page.getByRole("button", { name: "Remove" }).click();

  await expect(page.getByText("The member was removed.")).toBeVisible();
  await expect(memberRow(page, email)).toHaveCount(0);

  await signIn(context, { email });
  expect((await page.goto("/edit"))?.status()).toBe(403);
});

test("an admin cannot remove or demote themselves", async ({ page, context }) => {
  await signIn(context, SEED_PEOPLE.admin);
  await page.goto("/admin/members");
  const own = memberRow(page, SEED_PEOPLE.admin.email);

  await own.getByRole("link", { name: /Remove/ }).click();
  await page.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "You cannot change your own role or remove yourself",
  );

  await page.goto("/admin/members");
  await memberRow(page, SEED_PEOPLE.admin.email)
    .getByRole("link", { name: /Change role/ })
    .click();
  await page.getByRole("radio", { name: "Viewer" }).check();
  await page.getByRole("button", { name: "Change role" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "You cannot change your own role or remove yourself",
  );

  await page.goto("/admin/members");
  await expect(memberRow(page, SEED_PEOPLE.admin.email)).toContainText("Admin");
});

test("a page shows who last edited it", async ({ page, context }) => {
  const slug = unique("last-edited");
  await signIn(context, SEED_PEOPLE.editor);

  await page.goto("/edit/vendors/new");
  await page.getByLabel("Slug").fill(slug);
  await page.getByLabel("Name").fill(`Vendor ${slug}`);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("The vendor was created.")).toBeVisible();

  await page.goto(`/vendors/${slug}`);
  await expect(page.getByText(/^Last edited by Eden Editor on \d{1,2} \w+ \d{4}$/)).toBeVisible();
  await expect(page.getByText(SEED_PEOPLE.editor.email)).toHaveCount(0);
});

test("an admin opens a change in the audit log and sees what was changed", async ({
  page,
  context,
}) => {
  const email = `${unique("audited")}@example.com`;
  await signIn(context, SEED_PEOPLE.admin);
  await page.goto("/admin/members");
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("radio", { name: "Editor" }).check();
  await page.getByRole("button", { name: "Add member" }).click();

  await page.getByRole("link", { name: "View the audit log" }).click();
  const row = page.getByRole("row").filter({ hasText: `User: ${email}` });
  await expect(row).toContainText("Created");
  await row.getByRole("link", { name: /View change/ }).click();

  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`User: ${email}`);
  await expect(page.getByRole("row").filter({ hasText: "Email" })).toContainText(email);
});

test("an editor cannot see the audit log", async ({ page, context }) => {
  await signIn(context, SEED_PEOPLE.editor);
  expect((await page.goto("/admin/audit"))?.status()).toBe(403);
});
