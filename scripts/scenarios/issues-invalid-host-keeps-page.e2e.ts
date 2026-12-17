import { expect } from "e2e";

import { test, WEB } from "./treyam.ts";

test("An invalid host filter keeps the Issues page open", WEB, async ({ treyam, app, browser }) => {
  await treyam.project("demo");
  await treyam.open("/issues?host=true");

  await app.screenshot("issues-invalid-host");
  await expect(browser.locator("h1")).toHaveText("Issues");
});
