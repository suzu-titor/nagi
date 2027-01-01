// Build with the real pointer of Windows, which the tests with a pointer of their own cannot see:
// a mode is dragged off the switch in Build's page, and the sidebar that hides itself stays out
// over a web page while the mode changes under the pointer. Only where nobody is at the computer.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { join } from "node:path";
import { sleep, until } from "./app.mjs";
import { build, needsBuild } from "./build.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";
import { named, windowsOf } from "./windowing.mjs";

needsBuild();
if (!process.env.CI && process.env.NAGI_REAL_INPUT !== "1") {
  console.log("Skipped: moves the real pointer. Set NAGI_REAL_INPUT=1 when nobody is here.");
  process.exit(0);
}

const SIDEBAR = ".sh-peek > .ui-drawer-panel";
const [MOVE, DOWN, UP] = [0, 1, 2];

part("build-hand", async ({ run, docs, ui, step }) => {
  const b = build(run);
  const { windows, other } = windowsOf(run);
  let list;
  const ask = (action, args) =>
    JSON.parse(
      execFileSync(
        "powershell",
        [
          ...["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"],
          ...["-File", join(import.meta.dirname, "frame.ps1")],
          ...["-ProcessId", String(run.app.pid), "-Do", action],
          ...["-With", Buffer.from(JSON.stringify(args)).toString("base64")],
        ],
        { encoding: "utf8", windowsHide: true },
      ),
    );
  /** Takes the real pointer along these places of the interface, and leaves a picture. */
  const hand = async (steps, delay, name) => {
    const scale = await ui.page().evaluate(() => devicePixelRatio);
    const all = steps.flatMap(([x, y, what = MOVE]) => [x * scale, y * scale, what]);
    const shot = join(run.output, `${name}.png`);
    const said = ask("mouse", { steps: all.map(Math.round), delay, shot });
    assert.notEqual(said?.refused, true, "the window is in front");
  };
  const middle = (box) => [box.x + box.width / 2, box.y + box.height / 2];
  const rest = ([x, y], times) => Array.from({ length: times }, () => [x, y]);
  const sidebar = async (frame) => {
    const settings = await run.app.invoke("settings_load");
    Object.assign(settings.frame, { tabs: "top", sidebar: "left" }, frame);
    await run.app.invoke("settings_save", { settings });
    await run.app.invoke("plugin:event|emit", { event: "settings:changed", payload: settings });
    await sleep(500);
  };
  /** Where a mode is in the switch of Build's page, in the interface's pixels. */
  const inBuild = async (name) => {
    const box = await list.getByRole("radio", { name }).boundingBox();
    const page = await ui.page().locator(".t3-page").boundingBox();
    return middle({ ...box, x: box.x + page.x, y: box.y + page.y });
  };

  /** Notes from now on whether Browse or Research is on screen, and its sidebar with it. */
  const watch = () => {
    window.__out = [];
    clearInterval(window.__outs);
    window.__outs = setInterval(() => {
      const shown = (what) => document.querySelector(what)?.checkVisibility() === true;
      window.__out.push([shown(".sh-edge"), shown(".sh-peek > .ui-drawer-panel")]);
    }, 50);
  };

  /** As many pages as Nagi reads at once, none of which ever answers, as in a research. */
  const readSlowly = async () => {
    const slow = createServer(() => {});
    await new Promise((done) => slow.listen(0, "127.0.0.1", done));
    slow.unref();
    await ui.page().evaluate((at) => {
      const read = (address) =>
        window.__TAURI_INTERNALS__.invoke("lookup_read", { address, engine: `${at}find?q=%s` });
      window.__reading = 4;
      for (let i = 0; i < 4; i += 1) {
        void read(`${at}${i}`)
          .catch(() => {})
          .finally(() => {
            window.__reading -= 1;
          });
      }
    }, `http://127.0.0.1:${slow.address().port}/`);
  };

  await step("the sidebar stays out over a page while the mode changes", async () => {
    await b.start();
    await ui.openSample();
    // All of it is on the screen of the runner, or the pointer could not reach its lower end.
    ask("place", { x: 0, y: 0, width: 1000, height: 700, top: true });
    await sidebar({ compact: false });
    await ui.go(docs.guide);
    // Research has a page on screen too, as after choosing a tab there.
    await ui.layout("Research").click();
    await ui.page().locator("[data-tab]:visible").first().click();
    await ui.layout("Build").click();
    list = await b.shown();
    await until(() => run.app.invoke("t3_ready"), "Build to be ready", 60_000);
    await list.getByRole("radio", { name: "Build" }).waitFor();
    await sleep(500);
    const at = {};
    for (const name of ["Browse", "Research", "Build"]) at[name] = await inBuild(name);
    await list.getByRole("radio", { name: "Browse" }).click();
    await ui.layout("Browse").waitFor();
    await sidebar({ compact: true });
    const half = (await ui.page().evaluate(() => innerHeight)) / 2;
    const press = (place) => [...rest(place, 2), [...place, DOWN], [...place, UP]];
    const out = [[300, half], ...rest([1, half], 4), [60, half]];
    for (const [name, busy] of [
      ["Browse", false],
      ["Research", false],
      // What waits for the web holds nothing else up.
      ["Browse", true],
    ]) {
      if (busy) await readSlowly();
      await ui.page().evaluate(watch);
      const there = [...press(at.Build), ...rest(at.Build, 6), ...press(at[name])];
      await hand(
        [...out, ...there, ...rest(at[name], 5)],
        200,
        `over-a-page-in-${name}${busy ? "-busy" : ""}`,
      );
      const seen = await ui.page().evaluate(() => window.__out);
      if (busy) {
        assert.equal(await ui.page().evaluate(() => window.__reading), 4, "they are being read");
      }
      const inBuildAt = seen.findIndex(([shown], i) => i > 0 && !shown && seen[i - 1][0]);
      const back = seen.slice(inBuildAt).findIndex(([shown]) => shown) + inBuildAt;
      assert.ok(
        inBuildAt > 0 && back > inBuildAt,
        `it went to Build and on to ${name}: ${seen.map((s) => s.map(Number).join("")).join(" ")}`,
      );
      const after = seen.slice(back, back + 14).map(([, sidebar]) => sidebar);
      assert.ok(!after.includes(false), `it stays out in ${name}: ${after}`);
      // The pointer is where it was before now, which is not in the sidebar.
      await ui.page().locator(SIDEBAR).waitFor({ state: "detached" });
    }
    noProblems(run);
  });

  await step("Build is dragged off its own switch into a window of its own", async () => {
    await sidebar({ compact: false });
    await ui.layout("Build").click();
    await b.shown();
    await sleep(500);
    const from = await inBuild("Build");
    const free = [650, 350];
    const pull = [...rest(from, 2), [...from, DOWN], ...rest(from, 4)];
    const way = [0.1, 0.3, 0.6, 1].map((n) => from.map((v, i) => v + (free[i] - v) * n));
    await hand([...pull, ...way, ...rest(free, 2), [...free, UP]], 150, "dragged");
    await windows("Build");
    // Its page takes the size of the new window.
    const window = await other();
    await until(async () => {
      const place = await window.locator(".t3-page").boundingBox();
      const [width, height] = await list.evaluate(() => [innerWidth, innerHeight]);
      const off = [width - place.width, height - place.height];
      if (off.some((by) => Math.abs(by) > 2)) throw new Error(`Build is off by ${off}`);
      return true;
    }, "Build to fill its window");
    await sleep(500);
    await run.app.screenshot(join(run.output, "build-alone.png"), named("Build"));
    noProblems(run);
  });
});
