import { expect, test } from "@playwright/test";

// These tests sign in through the mock OIDC server that stands in for Google
// (test/e2e/support/serve-oidc.ts). It signs everyone in as the seed's editor,
// with no password, so going to sign-in comes straight back signed in.

test("opening a page signs you in and takes you back to it", async ({ page }) => {
  await page.goto("/edit/tools");

  await expect(page).toHaveURL(/\/edit\/tools$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Tools");
});

test("you have to sign in to see the Hub", async ({ page }) => {
  const signIns: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/sign-in") signIns.push(request.url());
  });

  await page.goto("/");

  expect(signIns).toHaveLength(1);
  await expect(page).toHaveURL(/\/$/);
});

test("signing out says you have signed out", async ({ page, context }) => {
  await page.goto("/edit");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Edit the Hub");

  await page.getByRole("button", { name: "Sign out" }).click();

  await expect(page.getByRole("heading", { level: 1 })).toHaveText("You have signed out");
  expect((await context.cookies()).map(({ name }) => name)).not.toContain("HUB_SESSION");
});
