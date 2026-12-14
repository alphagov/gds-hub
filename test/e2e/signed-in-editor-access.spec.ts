import { expect, test, type BrowserContext } from "@playwright/test";
import { SEED_PEOPLE, signInAs, type Person } from "./support/tokens.js";

// These tests run against the app with sign-in switched on (EDIT_MODE=jwt in
// playwright.config.ts), using the people in the synthetic seed. Each sign-in
// is a TOKEN cookie signed with a key made for this run.

async function signIn(context: BrowserContext, person: Person): Promise<void> {
  await signInAs(context, test.info().project.use.baseURL ?? "", person);
}

test("a person with no token is asked to sign in", async ({ page }) => {
  const response = await page.goto("/edit");

  expect(response?.status()).toBe(401);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "You need to sign in to make changes",
  );
  await expect(page.getByRole("link", { name: /sign in again/ })).toBeVisible();
});

test("a viewer is told to ask an admin for access", async ({ page, context }) => {
  await signIn(context, SEED_PEOPLE.viewer);

  const response = await page.goto("/edit");

  expect(response?.status()).toBe(403);
  await expect(page.getByText("Ask a GDS Hub admin to give you access.")).toBeVisible();
});

test("an editor can edit", async ({ page, context }) => {
  await signIn(context, SEED_PEOPLE.editor);

  await page.goto("/edit");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Edit the Hub");
  await expect(page.getByText(/test mode/i)).toHaveCount(0);
});
