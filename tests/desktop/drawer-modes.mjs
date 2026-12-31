// The sidebar that hides itself, while the mode changes with the switch in it: it stays out, in the
// same place, and goes only once the pointer has. Build has a list of its own in another page.
import assert from "node:assert/strict";
import { sleep, until } from "./app.mjs";
import { build, needsBuild } from "./build.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

needsBuild();

/** Notes where something is in every picture a page draws, from now on. */
const follow = (what) => {
  window.__seen = [];
  const look = () => {
    const at = document.querySelector(what)?.getBoundingClientRect();
    window.__seen.push(at ? [Math.round(at.left), Math.round(at.width)] : null);
    if (window.__seen.length < 2_000) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
};
const seen = (page) => page.evaluate(() => window.__seen);
const SIDEBAR = ".sh-peek > .ui-drawer-panel";
const LIST = '[data-slot="sidebar-container"]';

part("drawer-modes", async ({ run, ui, step }) => {
  const b = build(run);
  let list;

  for (const side of ["left", "right"]) {
    await step(`from Research to Build and back it stays out on the ${side}`, async () => {
      if (!list) {
        await b.start();
        await ui.openSample();
        await ui.layout("Build").click();
        list = await b.shown();
        // Left while it still loads, it would have no list yet.
        await until(() => run.app.invoke("t3_ready"), "Build to be ready", 60_000);
        await list.locator(LIST).waitFor({ state: "attached" });
        await ui.layout("Research").click();
      }
      const settings = await run.app.invoke("settings_load");
      Object.assign(settings.frame, { compact: true, tabs: "top", sidebar: side });
      await run.app.invoke("settings_save", { settings });
      await run.app.invoke("plugin:event|emit", { event: "settings:changed", payload: settings });
      const page = ui.page();
      await page.locator(`.sh-edge[data-side="${side}"]`).waitFor({ state: "attached" });
      await sleep(500);
      const [width, height] = await page.evaluate(() => [innerWidth, innerHeight]);
      const edge = side === "left" ? 2 : width - 2;
      await page.mouse.move(width / 2, height / 2);
      await page.mouse.move(edge, height / 2, { steps: 4 });
      await page.locator(SIDEBAR).waitFor();
      await sleep(500);
      const at = await page.locator(SIDEBAR).boundingBox();

      await list.evaluate(follow, LIST);
      await ui.layout("Build").click();
      await b.shown();
      const first = (
        await until(async () => {
          const all = await seen(list);
          return all.length > 3 && all;
        }, "Build to be drawn")
      ).slice(0, 3);
      const inside = await list.evaluate(() => innerWidth);
      const x = side === "left" ? 0 : inside - Math.round(at.width);
      for (const place of first) {
        assert.deepEqual(place, [x, Math.round(at.width)], "there from the first picture on");
      }
      await run.shot(`build ${side}`);
      // The real pointer is not over it, so it goes, as it does when the person moves away.
      const away = side === "left" ? -Math.round(at.width) : inside;
      await until(async () => (await seen(list)).at(-1)[0] === away, "the list to go");

      await list.evaluate(() => window.__nagi.peek(true, true));
      await until(() => list.locator(".nagi-modes").isVisible(), "the switch");
      await page.evaluate(follow, SIDEBAR);
      await list.getByRole("radio", { name: "Research" }).click();
      await page.locator(SIDEBAR).waitFor();
      const places = (
        await until(async () => {
          const all = (await seen(page)).filter(Boolean);
          return all.length > 3 && all;
        }, "the sidebar to be drawn")
      ).slice(0, 3);
      for (const [left] of places) {
        assert.ok(Math.abs(left - at.x) <= 1, `in its place at once: ${left}, not ${at.x}`);
      }
      await run.shot(`research ${side}`);
      await page.locator(SIDEBAR).waitFor({ state: "detached" });
      noProblems(run);
    });
  }
});
