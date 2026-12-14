import { expect, test } from "@playwright/test";

// These tests read the synthetic seed (src/db/seed/seed-data.ts). Run
// `npm run db:migrate && npm run db:seed` before running them locally.

const TOO_SHORT = "Enter at least 2 characters";

test("a reader searches from the box on the home page and opens a result", async ({ page }) => {
  await page.goto("/");
  await expect(
    page.getByRole("navigation", { name: "Menu" }).getByRole("link", { name: "Search" }),
  ).toHaveCount(0);

  await page.getByRole("searchbox", { name: "Search the GDS Hub" }).fill("software approval");
  await page.getByRole("button", { name: "Search" }).click();

  await expect(page).toHaveURL(/\/search\?q=software\+approval$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Search results");
  await expect(page.getByRole("heading", { level: 2 })).toContainText("software approval");
  await page.getByRole("link", { name: "Software approval policy" }).first().click();
  await expect(page).toHaveURL(/\/policies\/software-approval$/);
});

test("a reader searches from the box at the top of any page", async ({ page }) => {
  await page.goto("/tools/pipeline-pilot");

  await page.getByRole("searchbox", { name: "Search the GDS Hub" }).fill("software approval");
  await page.getByRole("button", { name: "Search" }).click();

  await expect(page).toHaveURL(/\/search\?q=software\+approval$/);
  await expect(page.getByRole("link", { name: "Software approval policy" }).first()).toBeVisible();
});

test("each result says what kind of thing it is and shows where the words match", async ({
  page,
}) => {
  await page.goto("/search?q=software");

  const first = page.locator(".app-search-results__item").first();
  await expect(first.locator("a")).toBeVisible();
  await expect(first).toContainText(
    /Policy|Tool|Instance|Vendor|Capability|Service|Guide|Guidance/,
  );
  await expect(first.locator("mark").first()).toBeVisible();
});

test("a search with no matches says so and gives advice", async ({ page }) => {
  await page.goto("/search?q=zzzqqxx");

  await expect(page.getByRole("heading", { level: 2 })).toContainText("There are no results");
  await expect(page.locator(".app-search-results__item")).toHaveCount(0);
});

test("a query that is too short shows the error and sends no request", async ({
  page,
  javaScriptEnabled,
}) => {
  test.skip(!javaScriptEnabled, "checks what the page script does");
  await page.goto("/search");
  const searches: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/search?")) searches.push(request.url());
  });

  const box = page.getByRole("searchbox", { name: "Search the GDS Hub" });
  await box.fill(" a ");
  await page.getByRole("button", { name: "Search" }).click();

  const summary = page.locator(".govuk-error-summary");
  await expect(summary).toBeVisible();
  await expect(summary).toBeFocused();
  await expect(summary).toContainText(TOO_SHORT);
  await expect(page.locator("#site-search-error")).toContainText(TOO_SHORT);
  expect(searches).toEqual([]);

  await box.fill("ab");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/\/search\?q=ab$/);
});

test("without JavaScript the server refuses a query that is too short with the same error", async ({
  request,
  page,
}) => {
  const response = await request.get("/search?q=a");
  expect(response.status()).toBe(400);
  expect(response.headers()["cache-control"]).toBe("no-store");

  await page.goto("/search?q=a");
  await expect(page.locator(".govuk-error-summary")).toContainText(TOO_SHORT);
  await expect(page.locator("#site-search-error")).toContainText(TOO_SHORT);
});

test("a reader limits the results to one type and sees only that type", async ({ page }) => {
  await page.goto("/search?q=software");
  const filter = page.getByLabel("Filter by type");
  await expect(filter).toHaveValue("");

  await filter.selectOption("policy");
  await page.getByRole("button", { name: "Apply filter" }).click();

  await expect(page).toHaveURL(/\/search\?q=software&type=policy$/);
  await expect(page.getByRole("heading", { level: 2 })).toContainText("in Policies");
  const items = page.locator(".app-search-results__item");
  await expect(items.first()).toBeVisible();
  for (const text of await items.allTextContents()) expect(text).toContain("Policy");
  await expect(filter).toHaveValue("policy");

  await filter.selectOption("");
  await page.getByRole("button", { name: "Apply filter" }).click();
  await expect(page).toHaveURL(/\/search\?q=software$/);
});

test("a reader lists everything of one type without typing any words", async ({ page }) => {
  await page.goto("/search");
  const filter = page.getByLabel("Filter by type");
  await expect(filter).toBeVisible();

  await filter.selectOption("policy");
  await page.getByRole("button", { name: "Apply filter" }).click();

  await expect(page).toHaveURL(/\/search\?type=policy$/);
  await expect(page.getByRole("heading", { level: 2 })).toContainText("in Policies");
  const items = page.locator(".app-search-results__item");
  await expect(items.first()).toBeVisible();
  for (const text of await items.allTextContents()) expect(text).toContain("Policy");
});
