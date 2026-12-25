// Independent layout of tabs, application rail, Ask Nagi and Notebook, the right-click menu on
// the sidebar and tab strip, keeping the page's scroll while moving them, and restart memory.
import assert from "node:assert/strict";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

part("layout", async ({ run, docs, ui, step }) => {
  const page = () => ui.page();
  const menu = () => page().getByRole("menu", { name: "Layout" });
  const item = (name) =>
    page().locator('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]', {
      hasText: name,
    });
  const settings = () => run.app.invoke("settings_load");

  const openLayoutMenu = async (selector) => {
    const box = await page().locator(selector).boundingBox();
    assert.ok(box, `expected ${selector} to be visible`);
    // Near the bottom-right empty area inside the sidebar or strip.
    const x = Math.round(box.x + box.width - 14);
    const y = Math.round(
      box.y + box.height - (selector === ".sb" ? 72 : Math.round(box.height / 2)),
    );
    await page().mouse.click(x, y, { button: "right" });
    await menu().waitFor();
  };

  await step("defaults put tabs on the left and the app rail on the right", async () => {
    await run.start();
    await ui.openSample();
    assert.equal(await page().locator(".sh").getAttribute("data-sidebar"), "left");
    assert.equal(
      await page().locator(".sh-frame > [data-side]").getAttribute("data-side"),
      "right",
    );
    await run.shot("defaults");
  });

  await step(
    "right-clicking the sidebar moves tabs to the top without moving the page's scroll",
    async () => {
      const web = await ui.go(docs.guide);
      // Make the page tall enough to scroll cleanly and verify scroll survives layout moves.
      const before = await web.evaluate(() => {
        const spacer = document.createElement("div");
        spacer.style.height = "2400px";
        document.body.append(spacer);
        window.scrollTo(0, 420);
        return Math.round(window.scrollY);
      });
      assert.ok(before >= 400, `scrolled to ${before}`);

      await openLayoutMenu(".sb");
      await item("Move tabs to the top").first().click();
      await page().locator(".sh-strip").waitFor();
      await until(async () => (await settings()).frame?.tabs === "top", "tabs saved on top");
      const after = await web.evaluate(() => Math.round(window.scrollY));
      assert.ok(Math.abs(after - before) <= 4, `scroll stayed put (${before} -> ${after})`);
      await run.shot("tabs-top");
    },
  );

  await step("the tab strip menu sets compact tabs, app rail side and sidebar width", async () => {
    await openLayoutMenu(".sh-strip");
    await item("Compact tabs").first().click();
    await until(async () => (await settings()).frame?.compactTabs === true, "compact tabs saved");

    await openLayoutMenu(".sh-strip");
    await item("App rail on the left").first().click();
    await until(async () => (await settings()).frame?.apps === "left", "app rail left saved");
    assert.equal(await page().locator(".sh-frame > [data-side]").getAttribute("data-side"), "left");

    await openLayoutMenu(".sh-strip");
    await item("Sidebar width").first().hover();
    await item("Wide").first().click();
    await page()
      .keyboard.press("Escape")
      .catch(() => {});
    await run.shot("compact-tabs-rail-left");
  });

  await step(
    "Ask Nagi and Notebook on different sides open together and survive a restart",
    async () => {
      await openLayoutMenu(".sh-strip");
      await item("Customize layout").first().click();
      const dialog = page().getByRole("dialog", { name: "Settings" });
      await dialog.waitFor();
      await dialog.locator(".lp").waitFor();
      await dialog.getByRole("combobox", { name: "Ask Nagi panel", exact: true }).selectOption({
        label: "On the left",
      });
      await dialog.getByRole("combobox", { name: "Notebook panel", exact: true }).selectOption({
        label: "On the right",
      });
      await ui.closeSettings();

      await ui.showConversation();
      await ui.showNotebook();
      await until(
        async () =>
          (await page().locator('[data-panel="agent"]').isVisible()) &&
          (await page().locator('[data-panel="notebook"]').isVisible()),
        "both panels visible together",
      );
      await run.shot("both-panels-together");

      assert.equal(await run.close(), 0);
      await run.start();
      await ui.openProject("Harbour tides");
      const s = await settings();
      assert.equal(s.frame.tabs, "top");
      assert.equal(s.frame.compactTabs, true);
      assert.equal(s.frame.apps, "left");
      assert.equal(s.frame.ask, "left");
      assert.equal(s.frame.notebook, "right");
    },
  );

  await step(
    "reset layout restores defaults and Undo brings the custom arrangement back",
    async () => {
      await openLayoutMenu(".sh-strip");
      await item("Reset layout").first().click();
      await until(async () => {
        const s = await settings();
        return s.frame.tabs === "left" && s.frame.apps === "right" && s.frame.ask === "right";
      }, "layout reset");
      await page().getByRole("button", { name: "Undo", exact: true }).click();
      await until(async () => {
        const s = await settings();
        return s.frame.tabs === "top" && s.frame.apps === "left" && s.frame.ask === "left";
      }, "layout undo");
      noProblems(run);
    },
  );
});
