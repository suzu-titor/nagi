// The sidebar that hides itself, over a page that never stands still: it slides out on either side,
// also beside the rail of apps, and the page is live and whole all the time. So does the rail.
import assert from "node:assert/strict";
import { sleep, until } from "./app.mjs";
import { camera, coloursOf, counted, isPage } from "./camera.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

part("drawer", async ({ run, ui, step }) => {
  const web = await camera();
  const page = () => ui.page();
  const colours = (points) => coloursOf(run, page(), points);
  const arrange = async (change) => {
    const settings = await run.app.invoke("settings_load");
    for (const [name, value] of Object.entries(change)) {
      settings[name] = { ...settings[name], ...value };
    }
    await run.app.invoke("settings_save", { settings });
    // The core tells every window but the one that asked, which is this one here.
    await run.app.invoke("plugin:event|emit", { event: "settings:changed", payload: settings });
  };
  const box = (what) => page().locator(what).boundingBox();
  const view = () => page().evaluate(() => [innerWidth, innerHeight]);
  const gone = (what) =>
    until(async () => (await page().locator(what).count()) === 0, `${what} to be gone`);
  /** Notes every place the panel is seen at, until it has stood still for a while. */
  const places = (what) =>
    page().evaluate(
      (what) =>
        new Promise((done) => {
          const seen = [];
          const begun = performance.now();
          let last = begun;
          const look = () => {
            const at = document.querySelector(what)?.getBoundingClientRect().left;
            if (at !== seen.at(-1)) {
              seen.push(at);
              last = performance.now();
            }
            const now = performance.now();
            if ((seen.length > 1 && now - last > 400) || now - begun > 4000) done(seen);
            else requestAnimationFrame(look);
          };
          look();
        }),
      `${what} > .ui-drawer-panel`,
    );
  /** The page draws while something happens: it is neither a picture of itself nor asleep. */
  const alive = async (tab, what) => {
    const before = await counted(tab);
    await until(async () => (await counted(tab)) > before + 10, `the page to go on ${what}`);
    assert.equal(await tab.evaluate(() => document.visibilityState), "visible");
    const picture = await page().locator(".browser-pane img").count();
    assert.equal(picture, 0, `no picture stands in for the page ${what}`);
  };

  let tab;
  /** Brings a panel out with the pointer and back, and looks at the page beside it. */
  const inAndOut = async (what, side, from) => {
    const [width, height] = await view();
    await page().mouse.move(width / 2, height / 2);
    const coming = places(what);
    await page().mouse.move(...from, { steps: 4 });
    const came = await coming;
    assert.ok(came.length >= 5, `it slides out: ${came}`);
    await alive(tab, "under it");
    const at = await box(what);
    const beyond = side === "left" ? at.x + at.width + 6 : at.x - 6;
    const [inside, beside] = await colours([
      [at.x + at.width / 2, at.y + at.height * 0.6],
      [beyond, at.y + at.height * 0.6],
    ]);
    assert.ok(!isPage(inside), `it is seen: ${inside}`);
    assert.ok(isPage(beside), `the page is there right up to it: ${beside}`);
    // It ends there with round corners, as a sheet does: what lies behind it shows in both.
    const near = side === "left" ? at.x + at.width + 2 : at.x - 3;
    const far = side === "left" ? at.x + at.width + 60 : at.x - 60;
    const [top, bottom] = [at.y + 2, at.y + at.height - 3];
    const [above, below, ...edges] = await colours([
      [near, top],
      [near, bottom],
      [far, top],
      [far, bottom],
    ]);
    assert.ok(!isPage(above) && !isPage(below), `round corners: ${above} and ${below}`);
    assert.ok(edges.every(isPage), `and straight between them: ${edges.join(" and ")}`);
    await run.shot(`${what.slice(1)} ${side}`);
    const going = places(what);
    await page().mouse.move(width / 2, height / 2, { steps: 4 });
    const went = await going;
    assert.ok(went.length >= 5, `it slides back: ${went}`);
    await gone(what);
    await sleep(100);
    const [whole] = await colours([[at.x + at.width / 2, at.y + at.height * 0.6]]);
    assert.ok(isPage(whole), `the page is whole again: ${whole}`);
    return at;
  };

  try {
    await step("on the left it slides out over a page that goes on, and back", async () => {
      await run.start({ agent: false });
      await ui.openSample();
      await arrange({ frame: { compact: true, tabs: "top" } });
      await page().locator(".sh-edge").waitFor({ state: "attached" });
      tab = await ui.go(web.url);
      const [, height] = await view();
      const at = await inAndOut(".sh-peek", "left", [2, height / 2]);
      assert.ok(Math.abs(at.x) <= 1, `at the edge: ${at.x}`);
    });

    await step(
      "on the right the edge is the rail of apps, and it comes out beside it",
      async () => {
        await arrange({ frame: { tabs: "right", sidebar: "right", apps: "right" } });
        await page().locator('.sh-edge[data-side="right"]').waitFor({ state: "attached" });
        await sleep(400);
        const [width, height] = await view();
        const at = await inAndOut(".sh-peek", "right", [width - 2, height * 0.6]);
        const rail = await box(".ap-rail");
        assert.ok(Math.abs(at.x + at.width - rail.x) <= 1, "beside the rail, not over it");
      },
    );

    await step("a rail that hides itself does the same", async () => {
      await arrange({ frame: { apps: "left" }, apps: { shown: true, autoHide: true } });
      await page().locator('.ap-edge[data-side="left"]').waitFor({ state: "attached" });
      await sleep(400);
      const [, height] = await view();
      await inAndOut(".ap-out", "left", [2, height * 0.6]);
    });

    await step(
      "a menu opens over the page while it is out, and Escape puts both away",
      async () => {
        await ui.button("Show sidebar").click();
        await page().locator("#nagi-rail").waitFor();
        await sleep(500);
        const at = await box("#nagi-rail");
        await page().mouse.click(at.x + 30, at.y + at.height * 0.6, { button: "right" });
        await page().getByRole("menu", { name: "Layout" }).waitFor();
        assert.ok(
          await page().locator("#nagi-rail").isVisible(),
          "the sidebar stays with its menu",
        );
        await page().keyboard.press("Escape");
        await page().getByRole("menu").waitFor({ state: "detached" });
        await page().locator("#nagi-rail button").first().focus();
        await page().keyboard.press("Escape");
        await gone("#nagi-rail");
        // The menu's picture stays for a moment under the page that has come back.
        await gone(".browser-pane img");
        await alive(tab, "once both are away");
      },
    );

    await step("it stays under the pointer after a new tab, and leaves with it", async () => {
      const [width, height] = await view();
      await page().mouse.move(width / 2, height / 2);
      await page().mouse.move(width - 2, height * 0.6, { steps: 4 });
      const rail = page().locator("#nagi-rail");
      await rail.waitFor();
      await sleep(500);
      await rail.getByRole("button", { name: "New tab", exact: true }).first().click();
      await sleep(900);
      assert.ok(await rail.isVisible(), "it is still there for the next choice");
      await run.shot("still out after a new tab");
      await page().mouse.move(width / 2, height / 2, { steps: 4 });
      await gone("#nagi-rail");
      noProblems(run);
    });
  } finally {
    web.close();
  }
});
