import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { SEED_PEOPLE, signInAs } from "./support/tokens.js";

// The sign-in error pages, scanned with axe for WCAG 2.2 AA. Runs against the
// app with sign-in switched on.

const WCAG_TAGS: readonly string[] = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function expectNoViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  expect(results.violations).toEqual([]);
}

test("the sign in page has no accessibility problems", async ({ page }) => {
  await page.goto("/edit");
  await expectNoViolations(page);
});

test("the ask an admin page has no accessibility problems", async ({ page, context }) => {
  await signInAs(context, test.info().project.use.baseURL ?? "", SEED_PEOPLE.viewer);
  await page.goto("/edit");
  await expectNoViolations(page);
});
