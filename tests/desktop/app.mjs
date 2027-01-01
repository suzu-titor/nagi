// Launches the built app on a disposable data folder and drives it through
// its browser's debugging port. The app is not changed for testing: everything
// here uses what it already reads from its environment.
import { execFile, execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import { constants, setPriority } from "node:os";
import { delimiter, join, resolve } from "node:path";
import {
  answers,
  CHROMIUM,
  connect,
  engineEnvironment,
  exe,
  following,
  forgetPort,
  interfacesIn,
  pagesIn,
  released,
} from "./engine.mjs";

export { BROWSER_ARGUMENTS } from "./engine.mjs";

export const repo = resolve(import.meta.dirname, "../..");
const windowScript = join(import.meta.dirname, "window.ps1");

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Tries until `work` returns something truthy, and says what was awaited. */
export async function until(work, what, ms = 15_000) {
  const end = Date.now() + ms;
  let last;
  do {
    try {
      const value = await work();
      if (value) return value;
      last = value;
    } catch (error) {
      last = error;
    }
    await sleep(100);
  } while (Date.now() < end);
  throw new Error(`Timed out waiting for ${what} (last: ${last?.message ?? String(last)})`);
}

/**
 * PATH without any folder that offers a real coding agent, so a test can never
 * start one, spend someone's quota or depend on their account.
 */
export function pathWithoutAgents() {
  const dirs = (process.env.PATH ?? "").split(delimiter).filter((dir) => {
    if (!dir) return false;
    return !["claude", "codex", "grok", "agy", "kimi"].some((name) =>
      ["exe", "cmd"].some((extension) => existsSync(join(dir, `${name}.${extension}`))),
    );
  });
  const path = dirs.join(delimiter);
  try {
    execFileSync("git", ["--version"], { env: environment(path), stdio: "ignore" });
  } catch {
    throw new Error("Git must be on PATH, in a folder that does not also hold a coding agent.");
  }
  return path;
}

/** This process's environment without anything that would steer the app. */
function environment(path, extra = {}) {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (!/^(path$|claude|nagi_|webview2_|simulated_)/i.test(name)) env[name] = value;
  }
  return { ...env, Path: path, NAGI_PLAIN_SAMPLE: "1", NAGI_ONLY_PATH: "1", ...extra };
}

/** Every app this process started and has not seen exit. */
const running = new Set();
process.on("exit", () => {
  for (const child of running) child.kill();
});
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));

/** Runs PowerShell and returns what it wrote. */
export function powershell(args) {
  return new Promise((done, fail) => {
    const options = { timeout: 60_000, windowsHide: true };
    const all = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", ...args];
    const child = execFile("powershell", all, options, (error, out, problem) =>
      error ? fail(new Error(problem || error.message)) : done(out.trim()),
    );
    // Windows keeps hidden helpers on its slowest cores while it saves power.
    if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_ABOVE_NORMAL);
  });
}

/** A picture of the whole screen, and its windows from the front to the back. */
export const desk = (out) =>
  powershell(["-File", join(import.meta.dirname, "desk.ps1"), "-Out", out]);

/** Moves, photographs or closes the window of one process. */
async function windowDo(pid, action, out, size, name, at) {
  const args = ["-File", windowScript, "-ProcessId", String(pid), "-Do", action];
  if (out) args.push("-Out", out);
  if (size) args.push("-Width", String(size[0]), "-Height", String(size[1]));
  if (name) args.push("-Name", name);
  if (at) args.push("-X", String(at[0]), "-Y", String(at[1]));
  return powershell(args).catch((error) => {
    throw new Error(`Window ${action} failed: ${error.message}`);
  });
}

/**
 * @param options.data    disposable data folder (NAGI_DATA_DIR)
 * @param options.output  folder for logs and screenshots
 * @param options.path    PATH the app sees
 * @param options.args    addresses to open, as Windows hands over a clicked link
 * @param options.env     further variables, inherited by the app's children
 * @param options.online  lets pages reach the internet
 * @param options.sound   lets sound out, for tests about how loud it is
 * @param options.browser further Chromium switches, such as a forced scale
 * @param options.welcome leaves the welcome of a first start on screen
 */
export async function launch({
  data,
  output,
  path,
  args = [],
  env = {},
  online = false,
  browser = "",
  sound = false,
  welcome = false,
}) {
  // Lets whoever shares this computer hold launches back, for example while
  // performance is being measured.
  const hold = process.env.NAGI_TEST_HOLD;
  while (hold && existsSync(hold)) await sleep(5_000);

  if (!existsSync(exe)) {
    throw new Error("No app to test. Build it with `pnpm build`, or set NAGI_EXE to a built one.");
  }
  await until(() => released(data), "the last run's browser to exit", 240_000);
  forgetPort(data);

  const steer = await engineEnvironment({ online, sound, browser });
  const log = openSync(join(output, "app.log"), "a");
  const child = spawn(exe, args, {
    env: environment(path, {
      // The other tests are about Nagi's own Build. Those of the service say where it is.
      ...(env.NAGI_BUILD_DIR ? {} : { NAGI_OLD_BUILD: "1" }),
      ...env,
      NAGI_DATA_DIR: data,
      ...steer,
    }),
    stdio: ["ignore", log, log],
  });
  closeSync(log);
  running.add(child);
  const gone = new Promise((done, fail) => {
    child.once("error", fail);
    child.once("exit", (code) => {
      running.delete(child);
      done(code);
    });
  });

  const browsers = [];
  const ended = async () => {
    for (const browser of browsers) await browser.close().catch(() => {});
    await until(() => released(data), "the browser to exit", 240_000);
  };
  const kill = async () => {
    child.kill();
    await gone;
    await ended();
  };

  try {
    await windowDo(child.pid, "back");
    const errors = [];
    const watch = async () => {
      const browser = await connect(join(data, "ui"));
      browsers.push(browser);
      const page = await until(() => interfacesIn(browser)[0], "the interface");
      page.setDefaultTimeout(15_000);
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      return page;
    };
    let ui = await watch();
    await ui.waitForSelector(".gr, .sh, .user-chooser", { timeout: 45_000 });
    if (!welcome && (await ui.locator(".wl").count())) {
      await ui.getByRole("button", { name: /^Skip (all|setup)$/ }).click();
      await ui.waitForSelector(".gr:not(.wl)");
    }

    const keep = (browser) => {
      browsers.push(browser);
      return browser;
    };
    const pageBrowser = following(join(data, "pages"), keep);
    let windows = new Map();
    const interfaces = following(join(data, "ui"), keep);
    const pages = async () => {
      const browser = await pageBrowser();
      return browser ? pagesIn(browser) : [];
    };

    return {
      child,
      ui,
      errors,
      /** Closes this connection with the app. One left open keeps the page's processes alive. */
      keep: (browser) => browsers.push(browser),
      pages,
      /** The same, without waiting for a first one. */
      pagesNow: async () => ((await answers(join(data, "pages"))) ? pages() : []),
      /** Ends the process that draws the interface. Returns the interface that comes back. */
      async crashInterface() {
        const session = await ui.context().newCDPSession(ui);
        const crashed = new Promise((done) => ui.once("crash", done));
        session.send("Page.crash").catch(() => {});
        await crashed;
        // A connection made before it is loaded again never hears of it.
        ui = await until(async () => {
          const again = await connect(join(data, "ui"));
          const page = interfacesIn(again)[0];
          if (page && (await page.locator(".gr, .sh").count())) {
            browsers.push(again);
            return page;
          }
          await again.close();
          return null;
        }, "the interface");
        ui.setDefaultTimeout(15_000);
        this.ui = ui;
        return ui;
      },
      /** Ends every connection. Nagi's own Chromium does not end while there is one. */
      letGo: () => Promise.all(browsers.splice(0).map((browser) => browser.close())),
      /**
       * Waits for something with nobody connected. Nagi's own Chromium holds back a window that a
       * page opens, and the page with it, for as long as a test driver looks on.
       */
      async unwatched(wait) {
        if (!CHROMIUM) return wait();
        await this.letGo();
        await wait();
        ui = await watch();
        this.ui = ui;
      },
      /** The first web page for which `match` is true. */
      page: (match, what) =>
        until(
          async () => {
            for (const page of await pages()) {
              if (await match(page)) return page;
            }
          },
          what,
          30_000,
        ),
      /** Calls a native command the way the interface does. */
      async invoke(command, args) {
        const result = await ui.evaluate(
          ([c, a]) =>
            window.__TAURI_INTERNALS__.invoke(c, a).then(
              (value) => ({ value }),
              (error) => ({ error: JSON.stringify(error) }),
            ),
          [command, args],
        );
        if (result.error) throw new Error(`${command}: ${result.error}`);
        return result.value;
      },
      /** The sample project without what comes in it, and without its page. */
      async openSample() {
        const { name } = await this.invoke("workspace_create_sample");
        const settings = await this.invoke("settings_load");
        // The tip about Ask takes a line from the first page.
        const general = { ...settings.general, askHintSeen: true };
        await this.invoke("settings_save", { settings: { ...settings, general } });
        await ui.reload();
        const resume = ui.getByRole("button", { name: `Resume ${name}`, exact: true });
        // Now and then Playwright does not get hold of Chromium's new document, though the window
        // shows it, and sees nothing from then on. It gets the next one.
        const seen = () =>
          resume.waitFor({ timeout: 8_000 }).then(
            () => true,
            () => false,
          );
        if (CHROMIUM && !(await seen())) await ui.reload();
        // Several of these at once make the PC slow, and that is not what they look at.
        const slow = { timeout: 60_000 };
        await resume.click(slow);
        await ui.waitForSelector(".sh", slow);
      },
      pid: child.pid,
      /** The window's size, in the pixels of an ordinary screen. */
      resize: (width, height, name) => windowDo(child.pid, "back", null, [width, height], name),
      screenshot: (file, name) => windowDo(child.pid, "shot", file, null, name),
      /** Puts a window somewhere on the screen. Without a name it is the main one. */
      place: (x, y, name) => windowDo(child.pid, "place", null, null, name, [x, y]),
      /** Closes one window beside the main one, as its close button does. */
      closeWindow: (name) => windowDo(child.pid, "close", null, null, name),
      /** How wide and high the inside of a window is, in physical pixels. */
      insideOf: async (name) =>
        (await windowDo(child.pid, "size", null, null, name)).trim().split(/\s+/).map(Number),
      /** Each child view of a window, with its place and size in physical pixels. */
      kids: async (name) => (await windowDo(child.pid, "kids", null, null, name)).trim(),
      /** What the taskbar calls each window. */
      windowNames: async () => (await windowDo(child.pid, "list")).split(/\r?\n/),
      /** The interfaces of the windows beside the main one. */
      async others() {
        if (!CHROMIUM) return interfacesIn(browsers[0]).filter((page) => page !== ui);
        const now = new Map();
        for (const page of interfacesIn(await interfaces())) {
          const label = await page.evaluate(
            () => window.__TAURI_INTERNALS__.metadata.currentWebview.label,
          );
          // The same window stays the same page, whichever connection it was found with.
          const before = windows.get(label);
          if (label !== "ui") now.set(label, before && !before.isClosed() ? before : page);
        }
        windows = now;
        return [...now.values()];
      },
      /**
       * Closes the window as a person does, with WM_CLOSE. Returns the exit code. With `anyway`
       * something is under way, so Nagi has to ask first.
       */
      async close({ anyway = false } = {}) {
        await windowDo(child.pid, "close");
        if (anyway) await ui.getByRole("button", { name: "Quit anyway" }).click();
        const code = await Promise.race([gone, sleep(15_000).then(() => "still running")]);
        if (code === "still running") await kill();
        else await ended();
        return code;
      },
      kill,
    };
  } catch (error) {
    await kill();
    throw error;
  }
}
