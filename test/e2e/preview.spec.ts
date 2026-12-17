/// <reference lib="dom" />
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

// Preview through the unauthenticated test mode editing pages, against the
// synthetic seed. Each test makes its own vendor, so reruns and the
// with-JavaScript and without-JavaScript runs don't clash.

const NOT_SAVED = /preview.*not saved|not saved.*preview/is;
let counter = 0;

function unique(): { slug: string; name: string } {
  counter += 1;
  const project = test.info().project.name.replace(/[^a-z]/g, "");
  const stamp = `${Date.now().toString(36)}-${counter}`;
  return { slug: `preview-${project}-${stamp}`, name: `Preview ${project} ${stamp}` };
}

async function addVendor(page: Page, slug: string, name: string): Promise<void> {
  await page.goto("/edit/vendors/new");
  await page.getByLabel("Slug").fill(slug);
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Description").fill("The saved description.");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/created/i).first()).toBeVisible();
}

test("preview shows the new text without saving it", async ({ page }) => {
  const { slug, name } = unique();
  await addVendor(page, slug, name);

  await page.getByLabel("Description").fill("Text that is only a preview.");
  await page.getByRole("button", { name: "Preview" }).click();

  await expect(page.locator(".govuk-notification-banner")).toContainText(NOT_SAVED);
  await expect(page.getByText("Text that is only a preview.")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(name);

  const live = await page.goto(`/vendors/${slug}`);
  expect(live?.status()).toBe(200);
  await expect(page.getByText("The saved description.")).toBeVisible();
  await expect(page.getByText("Text that is only a preview.")).toHaveCount(0);
});

test("save and publish from a preview saves what was previewed", async ({ page }) => {
  const { slug, name } = unique();
  await addVendor(page, slug, name);

  await page.getByLabel("Description").fill("Published from a preview.");
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByRole("button", { name: "Save" }).click();

  await expect(page.getByText(/saved|updated/i).first()).toBeVisible();
  await page.goto(`/vendors/${slug}`);
  // The text is also in the collapsed change history, so look for the page's own paragraph.
  await expect(
    page.getByRole("paragraph").filter({ hasText: "Published from a preview." }),
  ).toBeVisible();
});

test("continue editing goes back to the form with what you typed", async ({ page }) => {
  const { slug, name } = unique();
  await addVendor(page, slug, name);

  await page.getByLabel("Description").fill("Typed before previewing.");
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByRole("button", { name: "Continue editing" }).click();

  await expect(page.getByLabel("Description")).toHaveValue("Typed before previewing.");
  await page.goto(`/vendors/${slug}`);
  await expect(page.getByText("Typed before previewing.")).toHaveCount(0);
});

test("a preview of a record that has not been added yet saves it only when you choose", async ({
  page,
}) => {
  const { slug, name } = unique();
  await page.goto("/edit/vendors/new");
  await page.getByLabel("Slug").fill(slug);
  await page.getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Preview" }).click();

  await expect(page.locator(".govuk-notification-banner")).toContainText(NOT_SAVED);
  expect((await page.request.get(`/vendors/${slug}`)).status()).toBe(404);

  await page.getByRole("button", { name: "Save" }).click();
  expect((await page.request.get(`/vendors/${slug}`)).status()).toBe(200);
});

test("a preview with mistakes shows what is wrong and keeps what you typed", async ({ page }) => {
  await page.goto("/edit/vendors/new");
  await page.getByLabel("Slug").fill("Not A Slug");
  await page.getByLabel("Description").fill("Words that must survive.");
  await page.getByRole("button", { name: "Preview" }).click();

  await expect(page.getByRole("heading", { name: "There is a problem" })).toBeVisible();
  await expect(page.getByLabel("Description")).toHaveValue("Words that must survive.");
  await expect(page.locator(".govuk-notification-banner")).toHaveCount(0);
});

async function accessibilityViolations(page: Page): Promise<unknown[]> {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  return results.violations;
}

test("the preview page passes the accessibility checks", async ({ page }) => {
  test.skip(test.info().project.use.javaScriptEnabled === false, "axe needs JavaScript");
  const { slug, name } = unique();
  await addVendor(page, slug, name);
  await page.getByRole("button", { name: "Preview" }).click();

  expect(await accessibilityViolations(page)).toEqual([]);
});

test("the page for a preview that can't be saved passes the accessibility checks", async ({
  page,
}) => {
  test.skip(test.info().project.use.javaScriptEnabled === false, "axe needs JavaScript");
  const { slug, name } = unique();
  await addVendor(page, slug, name);
  await page.getByRole("button", { name: "Preview" }).click();
  // Stands in for a preview left open until it expired.
  await page.route("**/save", (route) => route.continue({ postData: "preview=expired" }));
  await page.getByRole("button", { name: "Save" }).click();

  await expect(page.getByRole("heading", { name: "The preview can’t be saved" })).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
});
