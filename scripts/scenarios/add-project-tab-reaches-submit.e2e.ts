import { expect } from "e2e";

import { test, WEB } from "./treyam.ts";

test(
  "Tab moves from the add-project Git URL field to its submit button",
  WEB,
  async ({ treyam, app, screen, browser }) => {
    await treyam.project("demo");
    await treyam.open();

    await screen.getByRole("combobox", "Projects").tap();
    await screen.getByRole("option", "Add project").tap();
    await screen.getByText("Git URL").tap();
    await screen.getByRole("combobox").fill("https://github.com/treyamsoft/treyam-assistant.git");
    const submit = screen.getByRole("button", "Continue (Enter)");
    await expect(submit).toBeEnabled();

    await browser.keyboard.press("Tab");
    await app.screenshot("after-tab");
    await expect(submit).toBeFocused();
  },
);
