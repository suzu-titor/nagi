// The real window's frame: what Windows is told is under the pointer, maximize, minimize,
// fullscreen and the caption buttons, at four interface scales. The window is asked and sent
// messages; the pointer and keyboard are only touched with NAGI_REAL_INPUT=1.
//
// The scales are forced on the interface (--force-device-scale-factor). The window's own scale
// stays that of the screen; the frame's arithmetic for other scales is unit tested in Rust.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { launch, pathWithoutAgents, repo, sleep, until } from "./app.mjs";
import { CHROMIUM } from "./engine.mjs";

/** What WM_NCHITTEST answers. */
const HT = {
  client: 1,
  caption: 2,
  minimize: 8,
  maximize: 9,
  left: 10,
  right: 11,
  top: 12,
  topLeft: 13,
  topRight: 14,
  bottom: 15,
  bottomLeft: 16,
  bottomRight: 17,
  close: 20,
};
const SC = { maximize: 0xf030, restore: 0xf120 };
const WM = { down: 0xa1, up: 0xa2 };

const output = join(process.env.NAGI_TEST_OUTPUT ?? resolve(repo, ".local/desktop"), "frame");
mkdirSync(output, { recursive: true });

/**
 * Starts the app, with a way to ask its window about itself. `again` is the folder of an earlier
 * start, to find what it left behind; without it the folder is new and removed afterwards.
 */
async function start(t, scale, again) {
  const data = again ?? mkdtempSync(join(tmpdir(), "nagi-desktop-frame-"));
  const app = await launch({
    data,
    output,
    path: pathWithoutAgents(),
    browser: scale ? `--force-device-scale-factor=${scale}` : "",
  });
  t.after(async () => {
    await app.kill().catch(() => {});
    if (!again) rmSync(data, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
  });
  const ask = (action, args = {}) =>
    JSON.parse(
      execFileSync(
        "powershell",
        [
          ...["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"],
          ...["-File", join(import.meta.dirname, "frame.ps1")],
          ...["-ProcessId", String(app.child.pid), "-Do", action],
          ...["-With", Buffer.from(JSON.stringify(args)).toString("base64")],
        ],
        { encoding: "utf8", windowsHide: true },
      ),
    );
  const info = () => {
    const seen = ask("info");
    // Windows lists the topmost first, whatever its place. Here the top left one comes first.
    seen.corners?.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    return seen;
  };
  const size = () => {
    const { client } = info();
    return [client[2] - client[0], client[3] - client[1]];
  };
  /** The code at each of some client points, in physical pixels. */
  const hits = (points) =>
    ask("hit", { points: points.flat().map(Math.round) }).map((answer) => answer.code);
  const press = (x, y, hit) => {
    ask("post", { x: Math.round(x), y: Math.round(y), message: WM.down, hit });
    ask("post", { x: Math.round(x), y: Math.round(y), message: WM.up, hit });
  };
  const dpr = await app.ui.evaluate(() => devicePixelRatio);
  // The interface says how big its buttons are once it has drawn them.
  await until(() => {
    const { overlay } = info();
    return overlay && overlay.rect[3] - overlay.rect[1] === Math.round(44 * dpr);
  }, "the frame to learn the size of the buttons");
  const middle = (part) => {
    const nth = { close: 0, maximize: 1, minimize: 2 }[part];
    return [size()[0] - (nth + 0.5) * 46 * dpr, 22 * dpr];
  };
  return { app, ask, info, size, hits, press, middle, dpr, data };
}

/** Client points of the toolbar: each shown button, and a stretch with nothing on it. */
const toolbar = (ui) =>
  ui.evaluate(() => {
    const bar = document.querySelector(".sh-toolbar");
    const buttons = [...bar.querySelectorAll("button:not(:disabled)")]
      .filter((el) => el.checkVisibility())
      .map((el) => {
        const box = el.getBoundingClientRect();
        return [box.x + box.width / 2, box.y + box.height / 2];
      });
    const y = bar.getBoundingClientRect().height / 2;
    let empty = null;
    for (let x = 4; x < innerWidth - 150 && !empty; x += 3) {
      const under = document.elementFromPoint(x, y);
      if (under && getComputedStyle(under).getPropertyValue("app-region") === "drag") {
        empty = [x, y];
      }
    }
    return { buttons, empty };
  });

for (const scale of [1, 1.25, 1.5, 2]) {
  test(`one bar, hit tested at ${scale * 100}%`, { timeout: 240_000 }, async (t) => {
    const w = await start(t, scale);
    assert.equal(w.dpr, scale);

    await t.test("Windows draws no title bar above the interface", () => {
      const { window, client, style, title } = w.info();
      assert.equal(client[1], window[1]);
      assert.ok(client[0] > window[0] && client[2] < window[2] && client[3] < window[3]);
      // Still an ordinary window, so it keeps its shadow, corners, Snap and animations.
      assert.ok(style & 0x00040000, "sizing frame");
      assert.equal(style & 0x00c00000, 0x00c00000, "caption style");
      assert.equal(title, "nagi");
    });

    await t.test("the edges resize and the three buttons are Windows buttons", () => {
      const [width, height] = w.size();
      const answers = w.hits([
        [1, 1],
        [width / 2, 1],
        [width - 2, 1],
        w.middle("minimize"),
        w.middle("maximize"),
        w.middle("close"),
        [-3, height / 2],
        [width + 2, height / 2],
        [width / 2, height + 3],
        [-3, height + 3],
        [width + 2, height + 3],
        [width / 2, height / 2],
      ]);
      assert.deepEqual(answers, [
        ...[HT.topLeft, HT.top, HT.topRight],
        ...[HT.minimize, HT.maximize, HT.close],
        ...[HT.left, HT.right, HT.bottom],
        ...[HT.bottomLeft, HT.bottomRight],
        HT.client,
      ]);
    });

    await t.test("the bar drags the window where it is empty, and only there", async () => {
      // Nagi's own Chromium leaves the bar to the interface, which moves the window itself.
      const bar = CHROMIUM ? HT.client : HT.caption;
      assert.deepEqual(w.hits([[w.size()[0] / 2, 30 * scale]]), [bar], "greeting");
      await w.app.openSample();
      await w.app.ui.waitForSelector(".sh-toolbar");
      await sleep(600);
      const { buttons, empty } = await toolbar(w.app.ui);
      const points = [...buttons, empty].map(([x, y]) => [x * scale, y * scale]);
      // Back, forward and reload are off on an empty tab; a narrow bar is left with More.
      assert.ok(buttons.length >= 1, `${buttons.length} buttons`);
      assert.deepEqual(w.hits(points), [...buttons.map(() => HT.client), bar]);
      if (CHROMIUM) {
        await w.app.ui.mouse.dblclick(...empty);
        await until(() => w.info().maximized, "a double click on the bar to maximize");
        await w.app.ui.getByRole("button", { name: "Restore" }).press("Enter");
        await until(() => !w.info().maximized, "the window to be restored");
        await sleep(600);
        await w.app.ui.mouse.dblclick(...buttons[0]);
        await sleep(600);
        assert.equal(w.info().maximized, false, "a button is no bar");
        await w.app.ui.keyboard.press("Escape");
      }
      await w.app.ui.screenshot({ path: join(output, `bar-${scale * 100}.png`) });
    });

    await t.test("maximize fills the work area and restore puts it back", async () => {
      const before = w.info().window;
      w.ask("sys", { command: SC.maximize });
      await until(() => w.info().maximized, "the window to maximize");
      const { client, work } = w.info();
      assert.deepEqual(client, work, "nothing hangs over the screen or under the taskbar");
      const [width] = w.size();
      // The screen's corner closes, and there is no edge left to drag.
      const [corner, top] = w.hits([
        [width - 1, 0],
        [width / 2, 1],
      ]);
      assert.equal(corner, HT.close);
      assert.notEqual(top, HT.top);
      await w.app.ui.getByRole("button", { name: "Restore" }).waitFor();
      w.ask("sys", { command: SC.restore });
      await until(() => !w.info().maximized, "the window to be restored");
      assert.deepEqual(w.info().window, before);
    });

    await t.test("pressing maximize and minimize does what they say", async () => {
      w.press(...w.middle("maximize"), HT.maximize);
      await until(() => w.info().maximized, "the button to maximize");
      w.press(...w.middle("maximize"), HT.maximize);
      await until(() => !w.info().maximized, "the button to restore");
      w.press(...w.middle("minimize"), HT.minimize);
      await until(() => w.info().minimized, "the button to minimize");
      w.ask("sys", { command: SC.restore });
      await until(() => !w.info().minimized, "the window to come back");
    });

    await t.test("F6 reaches the window buttons and Enter presses one", async () => {
      const { ui } = w.app;
      const focused = () =>
        ui.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
      for (let i = 0; i < 8 && (await focused()) !== "Minimize"; i++) await ui.keyboard.press("F6");
      assert.equal(await focused(), "Minimize");
      await ui.keyboard.press("Tab");
      assert.equal(await focused(), "Maximize");
      await ui.keyboard.press("Enter");
      await until(() => w.info().maximized, "Enter to maximize");
      await ui.getByRole("button", { name: "Restore" }).press("Enter");
      await until(() => !w.info().maximized, "Enter to restore");
    });

    await t.test("F11 covers the screen and gives the bar back", async () => {
      // Windows brings a window that was off the screen back onto it, so start on it.
      w.ask("place", { x: 200, y: 100, width: 1200, height: 800 });
      await sleep(300);
      const before = w.info().window;
      await w.app.ui.keyboard.press("F11");
      const full = await until(() => {
        const now = w.info();
        return !now.overlay.visible && now;
      }, "fullscreen");
      assert.deepEqual(full.client, full.monitor);
      assert.equal(await w.app.ui.locator(".ui-caption").isVisible(), false);
      await w.app.ui.keyboard.press("F11");
      await until(() => w.info().overlay.visible, "the window to come back");
      assert.deepEqual(w.info().window, before);
      assert.deepEqual(w.hits([w.middle("maximize")]), [HT.maximize]);
    });

    await t.test("the close button closes after saving", async () => {
      const gone = new Promise((done) => w.app.child.once("exit", done));
      w.press(...w.middle("close"), HT.close);
      assert.equal(await Promise.race([gone, sleep(15_000).then(() => "still running")]), 0);
    });
    assert.deepEqual(w.app.errors, []);
  });
}

test("a page's corners are rounded to its sheet", { timeout: 240_000 }, async (t) => {
  const server = createServer((_, response) => {
    response.setHeader("content-type", "text/html");
    response.end('<!doctype html><title>Red</title><body style="margin:0;background:#c33">');
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  t.after(() => server.close());
  const w = await start(t);
  const { ui } = w.app;
  await w.app.openSample();
  await ui.locator("#nagi-address").fill(`http://127.0.0.1:${server.address().port}/`);
  await ui.locator("#nagi-address").press("Enter");

  const count = (n, what) =>
    until(() => {
      const { corners } = w.info();
      return corners.length === n && corners;
    }, what);
  /** Where the page is, in physical pixels. */
  const page = () =>
    ui.evaluate(() => {
      const box = document.querySelector(".browser-pane").getBoundingClientRect();
      const px = (v) => Math.round(v * devicePixelRatio);
      return { left: px(box.left), top: px(box.top), right: px(box.right) };
    });
  const radius = Math.round(20 * w.dpr);
  const near = (a, b) => assert.ok(Math.abs(a - b) <= 1, `${a} is not at ${b}`);

  const [first] = await count(4, "all four corners");
  const at = await page();
  near(first[0], at.left);
  near(first[1], at.top);
  assert.deepEqual([first[2] - first[0], first[3] - first[1]], [radius, radius]);

  await ui.getByRole("button", { name: "Ask Nagi" }).click();
  await sleep(600);
  const both = await count(4, "the corners of a page between two panels");
  near(Math.max(...both.map((corner) => corner[2])), (await page()).right);

  // The corners take whatever the sheet's radius is, which themes and the corner setting change.
  const sheets = (value) =>
    ui.evaluate((v) => document.documentElement.style.setProperty("--radius-sheet", v), value);
  const sized = (css) =>
    until(() => {
      const { corners } = w.info();
      const px = Math.round(css * w.dpr);
      return corners.length === 4 && corners.every((c) => c[2] - c[0] === px);
    }, `corners of ${css}px`);
  await sheets("28px");
  await sized(28);
  await sheets("0px");
  await count(0, "no patches on square sheets");
  await sheets("");
  await sized(20);

  await ui.getByRole("button", { name: "Split view" }).click();
  await count(2, "only the bottom corners under a bar");
  await ui.getByRole("button", { name: "Close split view" }).first().click();
  await count(4, "the corners to come back");

  await ui.keyboard.press("Control+k");
  await count(0, "no corners while the page is put away");
  await ui.keyboard.press("Escape");
  await count(4, "the corners to come back with the page");
  await ui.screenshot({ path: join(output, "corners.png") });
});

/** A page of one colour, served on this computer. */
async function redPage(t) {
  const server = createServer((_, response) => {
    response.setHeader("content-type", "text/html");
    response.end('<!doctype html><title>Red</title><body style="margin:0;background:#c33">');
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}/`;
}

test("the window keeps the arrangement chosen for it", { timeout: 300_000 }, async (t) => {
  const url = await redPage(t);
  const first = await start(t);
  const { ui } = first.app;
  await first.app.openSample();
  await ui.locator("#nagi-address").fill(url);
  await ui.locator("#nagi-address").press("Enter");

  const corners = (w, n, what) =>
    until(() => {
      const found = w.info().corners;
      return found.length === n && found;
    }, what);
  /** Where the page is, in physical pixels. */
  const page = (w) =>
    w.app.ui.evaluate(() => {
      const box = document.querySelector(".browser-pane").getBoundingClientRect();
      const px = (v) => Math.round(v * devicePixelRatio);
      return { left: px(box.left), top: px(box.top), right: px(box.right) };
    });
  const near = (a, b) => assert.ok(Math.abs(a - b) <= 1, `${a} is not at ${b}`);
  const choose = async (work) => {
    await ui.getByRole("button", { name: "More", exact: true }).click();
    await ui.getByRole("menuitem", { name: "Settings" }).click();
    await ui.getByRole("button", { name: "Layout", exact: true }).click();
    await work(ui.getByRole("dialog"));
    await ui.keyboard.press("Escape");
    await ui.getByRole("dialog").waitFor({ state: "hidden" });
  };
  const pick = (label, value) => (dialog) =>
    dialog.getByLabel(label, { exact: true }).selectOption({ label: value });

  await t.test("with the sidebar on the right, the corners move with the page", async () => {
    await corners(first, 4, "the corners");
    const before = (await page(first)).left;
    await choose(pick("Tabs", "On the right"));
    await until(async () => {
      const { left } = await page(first);
      const [corner] = first.info().corners;
      return left < before && corner && Math.abs(corner[0] - left) <= 1;
    }, "the corners to follow");
    await sleep(600);
    await first.app.screenshot(join(output, "sidebar-right.png"));
  });

  await t.test("tabs along the top push the page down, corners and all", async () => {
    const before = (await page(first)).top;
    await choose(pick("Tabs", "Along the top"));
    await ui.locator('[data-region="tabs"]').waitFor();
    await until(async () => (await page(first)).top > before, "the page to make room");
    await sleep(600);
    near((await corners(first, 4, "the corners"))[0][1], (await page(first)).top);
    // Where no tab is, the strip has the interface's menu, so it isn't Windows' title bar. It
    // still maximizes the window as that would.
    const strip = await ui.locator('[data-region="tabs"]').boundingBox();
    const at = [(strip.x + strip.width - 12) * first.dpr, (strip.y + 16) * first.dpr];
    await first.app.screenshot(join(output, "tabs-top.png"));
    assert.deepEqual(first.hits([at]), [HT.client]);
    const empty = [strip.x + strip.width - 12, strip.y + 16];
    await ui.mouse.dblclick(...empty);
    await until(() => first.info().maximized, "the window to be maximized");
    await ui.mouse.dblclick(...empty);
    await until(() => !first.info().maximized, "the window to be as it was");
  });

  await t.test("a compact sidebar comes out over the page, which is put away", async () => {
    await choose((dialog) =>
      dialog.getByRole("switch", { name: /^Hide sidebar automatically/ }).click(),
    );
    await until(async () => (await ui.locator("#nagi-rail").count()) === 0, "the sidebar to go");
    await corners(first, 4, "the page to take its room");
    await ui.getByRole("button", { name: "Show sidebar" }).click();
    await ui.locator("#nagi-rail").waitFor();
    await corners(first, 0, "the page to be put away");
    await sleep(600);
    await first.app.screenshot(join(output, "compact-open.png"));
    await ui.keyboard.press("Escape");
    await until(async () => (await ui.locator("#nagi-rail").count()) === 0, "Escape to close it");
    await corners(first, 4, "the page to come back");
  });

  assert.equal(await first.app.close(), 0);
  const second = await start(t, undefined, first.data);

  await t.test("after a restart the window is arranged as it was left", async () => {
    const again = second.app.ui;
    if (!(await again.locator(".sh").count())) {
      await again
        .getByRole("button", { name: /Tide|sample|Sample/ })
        .first()
        .click();
    }
    await again.waitForSelector('.sh[data-sidebar="right"]');
    await again.locator('[data-region="tabs"]').waitFor();
    assert.equal(await again.locator("#nagi-rail").count(), 0, "the sidebar stays away");
  });
  assert.equal(await second.app.close(), 0);
});

test("real input: drag, double-click and Snap with the arrows", { timeout: 240_000 }, async (t) => {
  if (process.env.NAGI_REAL_INPUT !== "1") {
    return t.skip("moves the real pointer; set NAGI_REAL_INPUT=1 when nobody is at the computer");
  }
  const w = await start(t);
  if (w.ask("idle") < 60_000) return t.skip("someone is using the computer");
  w.ask("place", { x: 200, y: 100, width: 1200, height: 800, top: true });
  const { dpr } = w;
  const bar = [w.size()[0] / 2, 30 * dpr];
  const drag = [...bar, 0, ...bar, 1, bar[0] + 100, bar[1] + 60, 0, bar[0] + 100, bar[1] + 60, 2];
  const before = w.info().window;
  assert.equal(w.ask("mouse", { steps: drag.map(Math.round), delay: 120 }).refused, false);
  await until(() => w.info().window[0] === before[0] + 100, "the window to follow the pointer");

  const twice = [1, 2, 1, 2].flatMap((what) => [...bar, what]);
  w.ask("mouse", { steps: twice.map(Math.round), delay: 40 });
  await until(() => w.info().maximized, "a double click to maximize");
  w.ask("sys", { command: SC.restore });
  await until(() => !w.info().maximized, "the window to be restored");

  // Windows key and an arrow.
  assert.equal(w.ask("keys", { keys: [0x5b, 0x25] }).refused, false);
  await until(() => {
    const { frame, work } = w.info();
    return frame[0] === work[0] && frame[2] - frame[0] <= (work[2] - work[0]) / 2 + 2;
  }, "Win+Left to snap to the left half");
});
