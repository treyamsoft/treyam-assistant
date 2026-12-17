import { expect } from "e2e";

import { test, WEB } from "./treyam.ts";

test(
  "A seeded thread opens by its link and shows its history",
  WEB,
  async ({ treyam, app, screen }) => {
    const project = await treyam.project("demo");
    const thread = await treyam.thread({
      project,
      title: "Earlier work",
      messages: ["first", "second"],
    });
    await treyam.open(thread);

    await expect(screen.getByText("second fixture turn complete", { exact: false })).toBeVisible();
    await app.screenshot("thread");
  },
);
