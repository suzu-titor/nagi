// Nagi's own windows in the real app: a tab that is pulled out becomes a window and can be put
// back, and Browse, Research or Build comes off the switch and becomes one.
import assert from "node:assert/strict";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";
import { named, windowsOf } from "./windowing.mjs";

part("windows", async ({ run, docs, ui, step }) => {
  const app = () => run.app;
  const main = () => ui.page();
  const { row, titles, mode, windows, other, middle, pull, across, goes } = windowsOf(run);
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
    await goes(main(), "Browse");
    await pull(main(), row(main(), second), { x: 700, y: 300 });
    await windows(second);
    noProblems(run);
    assert.equal(await run.close(), 0);
    await run.start({ agent: true });
    if (await main().locator(".gr").isVisible())
      await main().locator(".gr-project .gr-row").click();
    await until(async () => (await titles(main())).length === 2, "both tabs");
    noProblems(run);
  });
});
