// Nagi's own windows in the real app: a tab that is pulled out becomes a window and can be put
// back, and Browse, Research or Build comes off the switch and becomes one.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { until } from "./app.mjs";
import { CHROMIUM } from "./engine.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";
import { named, windowsOf } from "./windowing.mjs";

part("windows", async ({ run, docs, ui, step }) => {
  const app = () => run.app;
  const main = () => ui.page();
  const { fills, row, titles, mode, windows, other, middle, pull, across, goes, inside } =
    windowsOf(run);
  let first;
  let second;

  await step("a tab that is pulled out becomes a window with its page", async () => {
    await run.start({ agent: true });
    await ui.openSample();
    const tell = async (when) => {
      const [width, height] = await app().insideOf();
      const seen = await main().evaluate(() => [
        innerWidth,
        innerHeight,
        devicePixelRatio,
        document.documentElement.clientWidth,
        document.documentElement.clientHeight,
      ]);
      console.log(`fill ${when}: client ${width}x${height}; view ${seen.join(",")}; ${await app().kids()}`);
    };
    await tell("before place");
    await app().place(0, 0);
    await tell("after place");
    await fills(main());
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
    await fills(page, named(second));
    await app().screenshot(`${run.output}/tab.png`, named(second));
    await run.shot("main without the tab");
  });

  await step("a page that is still loading says so in its window, and loads once", async () => {
    let asked = 0;
    let answer;
    const slow = createServer((question, reply) => {
      if (question.url !== "/slow") return void reply.writeHead(204).end();
      asked += 1;
      answer = () => reply.setHeader("content-type", "text/html").end("<title>Slow</title>There");
    });
    await new Promise((done) => slow.listen(0, "127.0.0.1", done));
    slow.unref();
    const url = `http://127.0.0.1:${slow.address().port}/slow`;
    try {
      const from = inside(await other());
      const page = from.page();
      await ui.address().focus();
      await main().keyboard.press("Control+t");
      await ui.address().fill(url);
      await ui.address().press("Enter");
      await until(() => asked === 1, "the page to be asked for");
      const before = (await app().windowNames()).filter(Boolean).length;
      await pull(main(), main().locator("[data-tab]").last(), { x: 700, y: 300 });
      // Not after its page: that has not even begun to come.
      let opened;
      if (CHROMIUM) {
        // Nobody can connect to a Chromium in which a page waits for its first word.
        const many = async () => (await app().windowNames()).filter(Boolean).length;
        await until(async () => (await many()) > before, "its window");
      } else {
        opened = await until(
          async () => (await app().others()).find((w) => w !== page),
          "its window",
        );
        await opened.getByText("Opening page…").waitFor();
      }
      assert.deepEqual(await titles(main()), [first]);
      answer();
      const web = await app().page((p) => p.url() === url, "the page");
      await until(() => web.evaluate(() => document.body.textContent === "There"), "its words");
      await opened?.getByText("Opening page…").waitFor({ state: "detached" });
      assert.equal(asked, 1);
      await app().closeWindow(named("Slow"));
      await windows(second);
    } finally {
      slow.closeAllConnections();
      slow.close();
    }
  });

  await step("the tab goes back when it is dropped on the other tabs", async () => {
    const page = await other();
    // To the front as well: another program lying over the tabs would be given the tab.
    await app().place(0, 0);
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

  await step(
    "a window of tabs goes along when its only tab is moved, and has new tabs",
    async () => {
      await goes(main(), "Browse");
      await pull(main(), row(main(), second), { x: 700, y: 300 });
      await windows(second);
      const page = await other();
      const at = () => page.evaluate(() => [screenX, screenY]);
      // Partly off the screen. Wherever it is let go, it comes to be on it, however small that is.
      await app().place(-200, 20, named(second));
      await until(async () => (await at())[0] < -100, "the window at its place");
      const from = await middle(row(page, second));
      await pull(page, row(page, second), { x: from.x + 160, y: from.y + 200 });
      await until(async () => (await at())[0] >= 0, "the window to have moved");
      await windows(second);
      // A link that opens a tab does so in this window, and so does Ctrl+T.
      const web = await app().page(
        async (p) => p.url() === docs.ferry && (await p.evaluate(() => innerWidth > 300)),
        "its page",
      );
      await web.evaluate((url) => {
        const link = Object.assign(document.createElement("a"), { href: url, target: "_blank" });
        link.textContent = "The guide";
        document.body.prepend(link);
      }, docs.guide);
      await web.getByText("The guide").click();
      await until(async () => (await titles(page)).length === 2, "the tab of the link");
      await inside(page).newTab(docs.ferry);
      await until(async () => (await titles(page)).length === 3, "a third tab");
      assert.deepEqual(await titles(main()), [first]);
      await app().screenshot(
        `${run.output}/tabs.png`,
        (await app().windowNames()).find((n) => n !== "nagi"),
      );
    },
  );

  await step("closing it closes its tabs, and one of them can be opened again", async () => {
    await app().closeWindow((await app().windowNames()).find((name) => name !== "nagi"));
    await windows();
    assert.deepEqual(await titles(main()), [first]);
    await ui.address().focus();
    await main().keyboard.press("Control+Shift+t");
    await until(async () => (await titles(main())).length === 2, "the tab again");
    [, second] = await titles(main());
  });

  await step("Nagi closes with windows open, and keeps their tabs", async () => {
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
