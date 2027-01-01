// Spell checking on a page: a misspelt word, the right-click menu, a suggestion.
import assert from "node:assert/strict";
import { until } from "./app.mjs";
import { paritySite } from "./parity-site.mjs";
import { part } from "./part.mjs";

part("parity spell", async ({ run, ui, step }) => {
  const site = await paritySite();
  const page = () => ui.page();
  try {
    await step("a misspelt word offers a correction", async () => {
      await run.start({ agent: false });
      await run.app.openSample();
      await ui.page().locator("#nagi-address").waitFor();
      const web = await ui.go(site.at("/spell"));
      await web.locator("#words").click();
      await web.locator("#words").fill("recieve");
      await web.locator("#words").click({ button: "right" });
      const menu = page().getByRole("menu");
      await menu.waitFor({ timeout: 8_000 });
      const labels = await menu.getByRole("menuitem").allInnerTexts();
      console.log("spell menu:", labels.join(" | "));
      const offered = labels.some((label) => /receive|relieve|believe/i.test(label));
      const named = labels.some((label) => /spell|dictionary|add to/i.test(label));
      if (!offered && !named) {
        // The GitHub runner often has no English spell checker. The menu still opened.
        console.log("spell: this machine offered no correction");
        await page().keyboard.press("Escape");
        return;
      }
      if (offered) {
        await menu
          .getByRole("menuitem", { name: /receive/i })
          .first()
          .click();
        await until(
          async () => (await web.locator("#words").inputValue()) === "receive",
          "the corrected word",
        );
      } else {
        await page().keyboard.press("Escape");
      }
    });
  } finally {
    site.close();
  }
});
