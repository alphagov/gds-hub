import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { SEED_PEOPLE, signInAs } from "./support/tokens.js";

// The pages only an admin can see, and the sign-in error pages, scanned with
// axe for WCAG 2.2 AA. Runs against the app with sign-in switched on.

const WCAG_TAGS: readonly string[] = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function expectNoViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  expect(results.violations).toEqual([]);
}

test("the sign in page has no accessibility problems", async ({ page }) => {
  await page.goto("/sign-in/callback");
  await expectNoViolations(page);
});

test("the signed out page has no accessibility problems", async ({ page }) => {
  await page.goto("/sign-out");
  await expectNoViolations(page);
});

test("the ask an admin page has no accessibility problems", async ({ page, context }) => {
  await signInAs(context, test.info().project.use.baseURL ?? "", SEED_PEOPLE.viewer);
  await page.goto("/edit");
  await expectNoViolations(page);
});

test("the edit page with the sign-out button has no accessibility problems", async ({
  page,
  context,
}) => {
  await signInAs(context, test.info().project.use.baseURL ?? "", SEED_PEOPLE.editor);
  await page.goto("/edit");
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expectNoViolations(page);
});

test("the members pages have no accessibility problems", async ({ page, context }) => {
  await signInAs(context, test.info().project.use.baseURL ?? "", SEED_PEOPLE.admin);

  await page.goto("/admin/members");
  await expectNoViolations(page);

  // With an error, so the error summary and messages are checked too.
  await page.getByRole("button", { name: "Add member" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expectNoViolations(page);

  const editor = page.getByRole("row").filter({ hasText: SEED_PEOPLE.editor.email });
  await editor.getByRole("link", { name: /Change role/ }).click();
  await expectNoViolations(page);

  await page.goto("/admin/members");
  await page
    .getByRole("row")
    .filter({ hasText: SEED_PEOPLE.editor.email })
    .getByRole("link", { name: /Remove/ })
    .click();
  await expectNoViolations(page);
});

test("the audit log pages have no accessibility problems", async ({ page, context }) => {
  await signInAs(context, test.info().project.use.baseURL ?? "", SEED_PEOPLE.admin);

  await page.goto("/admin/audit");
  await expectNoViolations(page);

  await page
    .getByRole("link", { name: /View change/ })
    .first()
    .click();
  await expectNoViolations(page);
});
