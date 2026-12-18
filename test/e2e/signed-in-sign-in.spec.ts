import { expect, test } from "@playwright/test";

// These tests sign in through the mock OIDC server that stands in for Google
// (test/e2e/support/serve-oidc.ts). It signs everyone in as the seed's editor.

test("signing in takes you back to the page you asked for", async ({ page }) => {
  await page.goto("/edit/tools");
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page).toHaveURL(/\/edit\/tools$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Tools");
});

test("signing out stops you editing", async ({ page }) => {
  await page.goto("/edit");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Edit the Hub");

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/$/);

  const response = await page.goto("/edit");
  expect(response?.status()).toBe(401);
});
