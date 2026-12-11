import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { silentLogger } from "../../src/lib/logger.js";
import { ORIGIN_VERIFY_HEADER } from "../../src/middleware/origin-verify.js";
import { fakeCatalogue } from "./catalogue-fixtures.js";
import { fakeContent } from "./content-fixtures.js";
import { noRedirects, startApp, testConfig, type RunningApp } from "./helpers.js";

// Invented for this test only.
const SECRET = "an-invented-origin-secret-for-tests-0123456789";

function appWith(originVerifySecret?: string) {
  return createApp({
    config: { ...testConfig, ...(originVerifySecret === undefined ? {} : { originVerifySecret }) },
    logger: silentLogger,
    catalogue: fakeCatalogue(),
    content: fakeContent(),
    redirects: noRedirects,
  });
}

describe("the CloudFront origin check", () => {
  let checked: RunningApp;
  let unchecked: RunningApp;

  beforeAll(async () => {
    checked = await startApp(appWith(SECRET));
    unchecked = await startApp(appWith());
  });

  afterAll(async () => {
    await checked.close();
    await unchecked.close();
  });

  it("lets through a request with the secret", async () => {
    const response = await fetch(`${checked.baseUrl}/tools`, {
      headers: { [ORIGIN_VERIFY_HEADER]: SECRET },
    });
    expect(response.status).toBe(200);
  });

  it.each([
    ["no header", {}],
    ["the wrong secret", { [ORIGIN_VERIFY_HEADER]: `${SECRET}x` }],
    ["an empty header", { [ORIGIN_VERIFY_HEADER]: "" }],
  ])("refuses a request with %s, without the page or the secret", async (_case, headers) => {
    const response = await fetch(`${checked.baseUrl}/tools`, { headers });
    const html = await response.text();

    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(html).not.toContain("Atlas Maker");
    expect(html).not.toContain(SECRET);
  });

  it("refuses assets and editing addresses too", async () => {
    for (const path of ["/assets/govuk-frontend.min.css", "/edit", "/admin/members"]) {
      expect((await fetch(`${checked.baseUrl}${path}`)).status, path).toBe(403);
    }
  });

  it("always answers the health check, for the load balancer", async () => {
    expect((await fetch(`${checked.baseUrl}/health`)).status).toBe(200);
  });

  it("checks nothing when no secret is set", async () => {
    expect((await fetch(`${unchecked.baseUrl}/tools`)).status).toBe(200);
  });
});
