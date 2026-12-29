// The desk and its sheets in the real window. For many arrangements it measures that every
// sheet has the same margin and the same four corners, and that each native page keeps to its
// sheet: the same edges, its corners cut to the same curve, and no line of the page or of the
// desk where the other belongs.
//
//   NAGI_SHEETS_SCALE=1.5   one scale instead of 100%, 125%, 150% and 200%
//   NAGI_SHEETS_PART=1/3    a third of the arrangements, to run several at once
//   NAGI_SHEETS_LOOK=dark   the theme it is measured and photographed in: light, dark, or an id
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { launch, pathWithoutAgents, repo, sleep, until } from "./app.mjs";

const output = join(process.env.NAGI_TEST_OUTPUT ?? resolve(repo, ".local/desktop"), "sheets");
mkdirSync(output, { recursive: true });
const look = process.env.NAGI_SHEETS_LOOK ?? "light";

const DESK = 8;
const PAGE = [204, 51, 51];

const press = (name, role = "button") => ({
  do: (ui) => ui.getByRole(role, { name, exact: true }).first().click(),
});
const mode = (name) => ({
  async do(ui) {
    await ui.getByRole("button", { name: "More", exact: true }).first().click();
    await ui.getByRole("menuitemradio", { name, exact: true }).click();
  },
});
const ask = press("Ask Nagi");
const notebook = press("Notebook");
const split = press("Split view");
const addApp = press("Add an app");
/** In Build's panel at the right. One that is open already offers it as a tab, or behind the plus. */
const tool = (name) => ({
  async do(ui) {
    const panel = ui.getByRole("button", { name: /^Right panel/ });
    if ((await panel.getAttribute("aria-pressed")) !== "true") await panel.click();
    // An empty panel offers all of them, with their keys.
    const first = ui.getByRole("region", { name: "Open a surface" });
    if (await first.isVisible()) return first.getByRole("button", { name }).click();
    await ui.getByRole("button", { name: "Open a surface" }).click();
    await ui.getByRole("menuitem", { name: new RegExp(`^${name}`) }).click();
  },
});
const newTab = { do: (ui) => ui.keyboard.press("Control+t") };
const app = {
  async do(ui) {
    await ui.locator(".ap-app").first().click();
    // The panel's page is made when it is first opened.
    await ui.locator(".ap-sheet .browser-pane").waitFor();
  },
};

const right = { frame: { tabs: "right", sidebar: "right" } };
const top = { frame: { tabs: "top" } };
/** The application rail is on the right unless an arrangement says otherwise. */
const railLeft = { frame: { apps: "left" } };
const withApp = { apps: { items: [{ id: "red", known: null, title: "Red", url: "$page" }] } };

/** What the window looks like, and how it gets there. */
const LAYOUTS = [
  { name: "browse" },
  { name: "new tab", steps: [newTab] },
  { name: "research", steps: [mode("Research")] },
  { name: "ask", steps: [ask] },
  { name: "notebook", steps: [notebook] },
  { name: "add an app", steps: [addApp] },
  { name: "app panel", set: withApp, steps: [app] },
  { name: "app and ask", set: withApp, wide: true, steps: [ask, app] },
  { name: "research and app list", steps: [mode("Research"), addApp] },
  { name: "split in columns", steps: [split] },
  { name: "split in rows", set: { frame: { split: "rows" } }, steps: [split] },
  { name: "split beside ask", wide: true, steps: [split, ask] },
  { name: "rail left", set: railLeft },
  {
    name: "rail left with app",
    set: { ...railLeft, ...withApp },
    steps: [app],
  },
  { name: "rail left in build", set: railLeft, steps: [mode("Build"), tool("Changes")] },
  { name: "tabs right", set: right },
  { name: "tabs right with ask", set: right, steps: [ask] },
  {
    name: "tabs right and rail left",
    set: { frame: { ...right.frame, ...railLeft.frame } },
    steps: [ask],
  },
  {
    name: "ask left and notebook right",
    set: { frame: { ask: "left", notebook: "right" } },
    wide: true,
    steps: [ask, notebook],
  },
  { name: "compact tabs", set: { frame: { compactTabs: true } } },
  { name: "compact tabs top", set: { frame: { tabs: "top", compactTabs: true } } },
  { name: "tabs top", set: top },
  { name: "tabs top and ask", set: top, steps: [ask] },
  { name: "compact", set: { frame: { compact: true } } },
  { name: "no rail", set: { apps: { shown: false } } },
  { name: "rail away", set: { apps: { autoHide: true } } },
  { name: "build", steps: [mode("Build")] },
  { name: "build with changes", steps: [mode("Build"), tool("Changes")] },
  { name: "build with browser", steps: [mode("Build"), tool("Browser")] },
  { name: "build with app", set: withApp, wide: true, steps: [mode("Build"), app] },
  { name: "build tabs right", set: right, steps: [mode("Build")] },
  { name: "maximized", window: "maximized", steps: [ask] },
  { name: "wide", size: [1900, 1000], steps: [ask] },
  { name: "narrow", size: [700, 800] },
  { name: "narrow app", size: [700, 800], set: withApp, steps: [app] },
  { name: "narrow build", size: [700, 800], steps: [mode("Build")] },
];
/** What the other scales are tried on: every kind of edge a page can have beside it. */
const SOME = new Set([
  ...["browse", "ask", "app panel", "split in columns", "split in rows", "tabs top"],
  ...["research", "build with changes", "build with browser", "narrow"],
]);

/** Everything measured, in physical pixels of the client area. Runs in the interface. */
function measure() {
  const px = (v) => Math.round(v * devicePixelRatio);
  const box = (el) => {
    const { left, top, right, bottom } = el.getBoundingClientRect();
    return { left: px(left), top: px(top), right: px(right), bottom: px(bottom) };
  };
  const seen = (what) =>
    [...document.querySelectorAll(what)].filter(
      (el) => el.checkVisibility() && !el.dataset.leaving,
    );
  const corners = (el) => {
    const style = getComputedStyle(el);
    return ["TopLeft", "TopRight", "BottomRight", "BottomLeft"].map((name) =>
      Number.parseFloat(style[`border${name}Radius`]),
    );
  };
  return {
    window: { left: 0, top: 0, right: px(innerWidth), bottom: px(innerHeight) },
    sheets: seen(".sh .sheet").map((el) => ({
      name: el.getAttribute("aria-label") ?? el.className,
      at: box(el),
      radii: corners(el),
    })),
    bars: seen(".sh-toolbar, .bw-head, .sh-strip, .ap-panel[data-alone] .ap-bar").map(box),
    rails: seen(".ap-rail").map(box),
    beside: seen(".sh .sb").map(box),
    below: [
      ...seen(".sh-switcher > *").map(box),
      // As wide as the window, with room above what stands in it.
      ...seen(".sh-foot").map((el) => ({ ...box(el), top: box(el.firstElementChild).top })),
    ],
    pages: seen(".browser-pane").map((el) => ({ at: box(el), sheet: box(el.closest(".sheet")) })),
    names: seen(".bw-title").map((el) => box(el).left + px(6)),
    talks: seen(".bw-talk").map((el) => box(el).left + px(24)),
    chrome: getComputedStyle(document.documentElement).getPropertyValue("--chrome").trim(),
  };
}

const OPPOSITE = { left: "right", right: "left", top: "bottom", bottom: "top" };

/** The gap between a side of a sheet and whatever is next to it there. */
function gapAt(side, sheet, seen) {
  const across = side === "left" || side === "right";
  const outward = side === "left" || side === "top" ? -1 : 1;
  const [from, to] = across ? ["top", "bottom"] : ["left", "right"];
  const other = OPPOSITE[side];
  const things = [
    ...seen.sheets.filter((s) => s.at !== sheet).map((s) => ({ kind: "sheet", at: s.at })),
    ...seen.bars.map((at) => ({ kind: "bar", at })),
    ...seen.rails.map((at) => ({ kind: "rail", at })),
    ...seen.beside.map((at) => ({ kind: "sidebar", at })),
    ...seen.below.map((at) => ({ kind: "panes", at })),
  ];
  let nearest = { kind: "window", gap: outward * (seen.window[side] - sheet[side]) };
  for (const { kind, at } of things) {
    if (at[from] >= sheet[to] || at[to] <= sheet[from]) continue;
    const gap = outward * (at[other] - sheet[side]);
    if (gap > -2 && gap < nearest.gap) nearest = { kind, gap };
  }
  return nearest;
}

function checkBench(seen, dpr) {
  const wrong = [];
  for (const { name, at, radii } of seen.sheets) {
    for (const side of ["left", "right", "bottom"]) {
      const { kind, gap } = gapAt(side, at, seen);
      // Without room for both, the tools lie over the conversation and end in the middle of it.
      const over = seen.sheets.some(
        (s) => s.at[side] < at[side] && s.at[OPPOSITE[side]] >= at[OPPOSITE[side]],
      );
      if (side === "left" && over) continue;
      // A line, or nothing. Only the bar for panes of a small window floats.
      const floats = kind === "panes" && Math.abs(gap - DESK * dpr) <= 1;
      if (!floats && (gap < -1 || gap > Math.ceil(dpr) + 1))
        wrong.push(`${name}: ${gap}px to the ${kind} at the ${side}`);
    }
    if (radii.some((r) => r !== 0)) wrong.push(`${name}: corners of ${radii.join(", ")}`);
  }
  assert.deepEqual(wrong, [], JSON.stringify(seen));
}

function checkSheets(seen, dpr, radius, building) {
  // Build is a workbench from edge to edge, with lines between its parts and no desk around them.
  if (building) return checkBench(seen, dpr);
  assert.ok(seen.sheets.length > 0, "there is a sheet");
  const wrong = [];
  for (const { name, at, radii } of seen.sheets) {
    for (const side of ["left", "top", "right", "bottom"]) {
      const { kind, gap } = gapAt(side, at, seen);
      // The bar and the rail are the desk themselves, so a sheet begins where they end.
      const wanted = kind === "bar" || kind === "rail" ? 0 : Math.round(DESK * dpr);
      if (Math.abs(gap - wanted) > 1) wrong.push(`${name}: ${gap}px to the ${kind} at the ${side}`);
    }
    if (radii.some((r) => r !== radius)) wrong.push(`${name}: corners of ${radii.join(", ")}`);
  }
  for (const at of seen.beside) {
    for (const side of ["left", "right"]) {
      const { kind, gap } = gapAt(side, at, seen);
      if (kind === "sidebar" || Math.abs(gap - Math.round(DESK * dpr)) <= 1) continue;
      wrong.push(`the sidebar: ${gap}px to the ${kind} at the ${side}`);
    }
  }
  // The conversation's name stands on the line of the words below it.
  for (const [i, name] of seen.names.entries()) {
    const off = name - seen.talks[i];
    if (Math.abs(off) > 1) wrong.push(`the conversation's name: ${off}px off its sheet's words`);
  }
  assert.deepEqual(wrong, [], JSON.stringify(seen.sheets));
}

/** The corner windows a set of pages should have, as [left, top, right, bottom]. */
function expectedCorners(seen, dpr, radius) {
  const size = Math.round(radius * dpr);
  return seen.pages.flatMap(({ at, sheet }) =>
    [
      ["left", "top"],
      ["right", "top"],
      ["right", "bottom"],
      ["left", "bottom"],
    ]
      .filter((sides) => sides.every((side) => Math.abs(at[side] - sheet[side]) <= 1))
      .map(([x, y]) => {
        const left = x === "left" ? at.left : at.right - size;
        const upper = y === "top" ? at.top : at.bottom - size;
        return [left, upper, left + size, upper + size];
      }),
  );
}

/** Colours of a picture at some points, read by the interface's own canvas. */
const colours = (ui, file, points) =>
  ui.evaluate(
    async ([data, points]) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const picture = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = new OffscreenCanvas(picture.width, picture.height);
      const context = canvas.getContext("2d");
      context.drawImage(picture, 0, 0);
      return points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data.slice(0, 3)]);
    },
    [readFileSync(file).toString("base64"), points],
  );

async function redPage(t) {
  const server = createServer((_, response) => {
    response.setHeader("content-type", "text/html");
    response.end(
      '<!doctype html><title>Red</title><body style="margin:0;background:#c33"><p style="margin:60px">Red.',
    );
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}/`;
}

const [part, parts] = (process.env.NAGI_SHEETS_PART ?? "1/1").split("/").map(Number);
const scales = process.env.NAGI_SHEETS_SCALE
  ? [Number(process.env.NAGI_SHEETS_SCALE)]
  : [1, 1.25, 1.5, 2];

for (const scale of scales) {
  test(`sheets at ${scale * 100}%`, { timeout: 600_000 }, async (t) => {
    const data = mkdtempSync(join(tmpdir(), "nagi-desktop-sheets-"));
    const url = await redPage(t);
    const started = await launch({
      data,
      output,
      path: pathWithoutAgents(),
      browser: `--force-device-scale-factor=${scale}`,
    });
    t.after(async () => {
      await started.kill().catch(() => {});
      rmSync(data, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
    });
    const { ui } = started;
    const asking = (action, args) => [
      "powershell",
      [
        ...["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"],
        ...["-File", join(import.meta.dirname, "frame.ps1")],
        ...["-ProcessId", String(started.child.pid), "-Do", action],
        ...["-With", Buffer.from(JSON.stringify(args)).toString("base64")],
      ],
      { encoding: "utf8", windowsHide: true },
    ];
    const window = (action, args = {}) => JSON.parse(execFileSync(...asking(action, args)));
    const { work } = window("info");
    /** The size in CSS pixels, less what does not fit on this screen. */
    const place = ([width, height]) => {
      const atMost = (want, room) => Math.min(Math.round(want * scale), room);
      window("place", {
        ...{ x: work[0], y: work[1] },
        ...{ width: atMost(width, work[2] - work[0]), height: atMost(height, work[3] - work[1]) },
      });
    };

    await started.openSample();
    await ui.locator("#nagi-address").fill(url);
    await ui.locator("#nagi-address").press("Enter");
    await until(() => ui.locator(".browser-pane").count(), "the page");
    // Longer than a change waits to be saved.
    await sleep(1_000);
    const plain = await started.invoke("settings_load");
    const all = await started.invoke("workspace_list");
    const project = all.find((one) => one.path);
    const fresh = await started.invoke("session_load", { workspaceId: project.id });
    const address = ui.url();
    const radius = await ui.evaluate(() =>
      Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--radius-sheet"),
      ),
    );

    /** Starts the interface again with these settings, in Browse with one page open. */
    const arrange = async (set = {}) => {
      const filled = JSON.parse(JSON.stringify(set).replaceAll("$page", url));
      const settings = {
        ...plain,
        ...themed(plain),
        frame: { ...plain.frame, apps: "right" },
      };
      for (const [section, patch] of Object.entries(filled)) {
        settings[section] = { ...settings[section], ...patch };
      }
      await started.invoke("settings_save", { settings });
      // As it was with one page open, whatever the last arrangement left behind.
      await started.invoke("session_save", { workspaceId: project.id, state: fresh });
      await ui.goto(address);
      await ui.waitForSelector(".gr, .sh");
      if (await ui.locator(".gr").count()) {
        await ui.locator(".gr-project .gr-row, .gr-row").first().click();
      }
      await ui.waitForSelector(".sh-toolbar, .bw-head");
    };

    for (const [i, layout] of LAYOUTS.entries()) {
      if (scale !== 1 && !SOME.has(layout.name)) continue;
      if (i % parts !== part - 1) continue;
      await t.test(layout.name, { timeout: 90_000 }, async () => {
        if (layout.window === "maximized") window("sys", { command: 0xf030 });
        else place(layout.size ?? [layout.wide ? 1700 : 1360, 860]);
        await arrange(layout.set);
        for (const step of layout.steps ?? []) await step.do(ui);
        const file = join(output, `${layout.name.replaceAll(" ", "-")}-${scale * 100}-${look}.png`);
        const building = /build/.test(layout.name);
        let seen;
        try {
          // Until everything has come to rest, pages and their corners included.
          await until(
            async () => {
              const before = JSON.stringify(await ui.evaluate(measure));
              await sleep(250);
              seen = await ui.evaluate(measure);
              return before === JSON.stringify(seen) && (await quiet(ui));
            },
            "the window to come to rest",
            20_000,
          );
          checkSheets(seen, scale, radius, building);
          const wanted = building ? [] : expectedCorners(seen, scale, radius);
          await until(
            () => {
              const { corners } = window("info");
              const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 1);
              return (
                corners.length === wanted.length &&
                wanted.every((corner) => corners.some((other) => near(corner, other)))
              );
            },
            `corners at ${JSON.stringify(wanted)}`,
            10_000,
          );
        } finally {
          await started.screenshot(file);
        }
        if (seen.pages.length && !building) await checkPages(ui, file, seen, window("info"));
        if (layout.window === "maximized") window("sys", { command: 0xf120 });
      });
    }
    if (part === 1) {
      await t.test("a page keeps its corners while a panel is dragged", async () => {
        place([1360, 860]);
        await arrange();
        await ask.do(ui);
        await until(() => window("info").corners.length === 4, "the page and its corners");
        const bar = await ui
          .getByRole("separator", { name: /^(Ask Nagi|Notebook) width$/ })
          .boundingBox();
        const [x, y] = [bar.x + bar.width / 2, bar.y + bar.height / 2];
        await ui.mouse.move(x, y);
        await ui.mouse.down();
        const watched = promisify(execFile)(...asking("watch", { ms: 5_000 }));
        let over = false;
        watched.finally(() => {
          over = true;
        });
        for (let i = 0; !over; i++) {
          await ui.mouse.move(x + 90 * Math.sin(i / 9), y);
          await sleep(16);
        }
        await ui.mouse.up();
        const seen = JSON.parse((await watched).stdout);
        t.diagnostic(JSON.stringify(seen));
        assert.ok(seen.places > 20, `the page follows the drag: ${JSON.stringify(seen)}`);
        assert.ok(seen.longest < 34, `the corners stay on it: ${JSON.stringify(seen)}`);
      });
    }
    assert.equal(await started.close(), 0);
  });
}

/** Nothing is moving any more. */
const quiet = (ui) =>
  ui.evaluate(
    () =>
      !document
        .getAnimations()
        .some((a) => a.playState === "running" && a.effect.getComputedTiming().endTime < 5000),
  );

/** The chosen theme, as Settings would save it. */
function themed(settings) {
  if (look === "light" || look === "dark") return { theme: look };
  return { theme: "light", look: { ...settings.look, lightTheme: look } };
}

/** Looks at the picture: the desk outside each page, the page inside it, and round corners. */
async function checkPages(ui, file, seen, { client, frame }) {
  // The picture is of the whole window, whose client area begins inside its frame.
  const pick = (points) =>
    colours(
      ui,
      file,
      points.map(([x, y]) => [x + client[0] - frame[0], y + client[1] - frame[1]]),
    );
  const chrome = [1, 3, 5].map((at) => Number.parseInt(seen.chrome.slice(at, at + 2), 16));
  const close = (a, b, by) => a.every((v, i) => Math.abs(v - b[i]) <= by);
  const wrong = [];
  for (const { at, sheet } of seen.pages) {
    const middle = [Math.round((at.left + at.right) / 2), Math.round((at.top + at.bottom) / 2)];
    const edges = {
      left: [at.left, middle[1], -1, 0],
      right: [at.right - 1, middle[1], 1, 0],
      top: [middle[0], at.top, 0, -1],
      bottom: [middle[0], at.bottom - 1, 0, 1],
    };
    for (const [side, [x, y, dx, dy]] of Object.entries(edges)) {
      const [inside, outside] = await pick([
        [x, y],
        [x + 3 * dx, y + 3 * dy],
      ]);
      if (!close(inside, PAGE, 6)) wrong.push(`${side}: ${inside} at the page's edge`);
      if (Math.abs(at[side] - sheet[side]) <= 1 && !close(outside, chrome, 24)) {
        wrong.push(`${side}: ${outside} on the desk`);
      }
    }
    for (const [x, y] of [
      [at.left, at.top],
      [at.right - 1, at.top],
      [at.right - 1, at.bottom - 1],
      [at.left, at.bottom - 1],
    ]) {
      const atTop = y === at.top;
      if (atTop && at.top - sheet.top > 1) continue;
      const [corner] = await pick([[x, y]]);
      if (!close(corner, chrome, 6)) wrong.push(`${corner} in the corner at ${x}, ${y}`);
    }
  }
  assert.deepEqual(wrong, []);
}
