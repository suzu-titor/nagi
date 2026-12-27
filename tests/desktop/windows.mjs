// Nagi's own windows in the real app: a tab that is pulled out becomes a window and can be put
// back, and Browse, Research or Build comes off the switch and becomes one.
import assert from "node:assert/strict";
import { sleep, until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

part("windows", async ({ run, docs, ui, step }) => {
  const app = () => run.app;
  const main = () => ui.page();
  const list = (page) => page.getByRole("list", { name: "Tabs" });
  const row = (page, name) => list(page).getByRole("button", { name, exact: true });
  const titles = (page) =>
    list(page)
      .locator("[data-tab]")
      .evaluateAll((all) => all.map((el) => el.title));
  const mode = (page, name) => page.locator("[data-modes]").getByRole("radio", { name });
  const named = (name) => `${name} - nagi`;
  /** Waits for these windows, and no others, beside the main one. */
  const windows = (...expected) =>
    until(async () => {
      const now = (await app().windowNames()).filter((name) => name !== "nagi").sort();
      const same = JSON.stringify(now) === JSON.stringify(expected.map(named).sort());
      if (!same) throw new Error(`they are ${now.join(", ") || "none"}`);
      return app().others().length === expected.length;
    }, `the windows ${expected.join(", ") || "to go"}`);
  /** The interface of the only other window, once it shows something. */
  const other = async () => {
    const page = await until(() => app().others()[0], "another window");
    page.setDefaultTimeout(15_000);
    await page.waitForSelector(".sh");
    return page;
  };
  const middle = async (locator) => {
    const box = await locator.boundingBox();
    return { x: box.x + Math.min(50, box.width / 2), y: box.y + box.height / 2 };
  };
  /** Takes hold of something and lets go of it at a point of its window. */
  const pull = async (page, locator, to, { hold = 0, before } = {}) => {
    const from = await middle(locator);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    if (hold) await sleep(hold);
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 4 });
    // The picture that follows the pointer is drawn one move after the other.
    await sleep(400);
    await before?.();
    await page.mouse.up();
  };
  /** Where a place of one window is, seen from another. */
  const across = async (from, to, at) => {
    const corner = (page) => page.evaluate(() => [screenX, screenY]);
    const [a, b] = [await corner(from), await corner(to)];
    return { x: at.x + b[0] - a[0], y: at.y + b[1] - a[1] };
  };
  let first;
  let second;

  await step("a tab that is pulled out becomes a window with its page", async () => {
    await run.start({ agent: true });
    await ui.openSample();
    await app().place(0, 0);
    await ui.go(docs.guide);
    const web = await ui.newTab(docs.ferry);
    await web.evaluate(() => (window.kept = "the same page"));
    await until(async () => (await titles(main())).length === 2, "two tabs");
    [first, second] = await titles(main());
    await pull(main(), row(main(), second), { x: 700, y: 300 });
    await windows(second);
    const page = await other();
    assert.deepEqual(await titles(main()), [first]);
    assert.equal(await web.evaluate(() => window.kept), "the same page");
    await until(() => web.evaluate(() => innerWidth > 300 && innerHeight > 200), "its page");
    assert.equal(await page.locator("[data-modes]").count(), 0);
    await app().screenshot(`${run.output}/tab.png`, named(second));
    await run.shot("main without the tab");
  });

  await step("the tab goes back when it is dropped on the other tabs", async () => {
    const page = await other();
    await app().place(640, 200, named(second));
    const near = () => page.evaluate(() => Math.abs(screenX * devicePixelRatio - 640) < 12);
    await until(near, "the window to know that it has moved");
    const at = await across(page, main(), await middle(row(main(), first)));
    await pull(page, row(page, second), at, { before: () => run.shot("over the tabs") });
    await windows();
    await until(async () => (await titles(main())).length === 2, "both tabs");
  });

  await step("a mode that is held comes off and becomes a window", async () => {
    await pull(main(), mode(main(), "Build"), { x: 700, y: 400 }, { hold: 500 });
    await windows("Build");
    const page = await other();
    assert.equal(await page.locator("[data-modes]").getByRole("radio").count(), 1);
    await app().screenshot(`${run.output}/build.png`, named("Build"));
    await run.shot("main without Build");
  });

  await step("its button in the main window brings it back", async () => {
    const page = await other();
    await page.getByRole("button", { name: "Bring Build back to the main window" }).click();
    await windows();
    await until(
      async () => (await mode(main(), "Build").getAttribute("aria-checked")) === "true",
      "Build in the main window",
    );
  });

  await step("Nagi closes with windows open, and keeps their tabs", async () => {
    await mode(main(), "Browse").click();
    await pull(main(), row(main(), second), { x: 700, y: 300 });
    await windows(second);
    noProblems(run);
    assert.equal(await run.close(), 0);
    await run.start({ agent: true });
    if (await main().locator(".gr").isVisible()) await main().locator(".gr-project .gr-row").click();
    await until(async () => (await titles(main())).length === 2, "both tabs");
    noProblems(run);
  });
});
