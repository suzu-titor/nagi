// Launches the built app on a disposable data folder and drives it through
// WebView2's debugging port. The app is not changed for testing: everything
// here uses what it already reads from its environment.
import { execFile, execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, rmSync } from "node:fs";
import { constants, setPriority } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { chromium } from "playwright-core";

export const repo = resolve(import.meta.dirname, "../..");
const windowScript = join(import.meta.dirname, "window.ps1");

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const LOCAL = ["127.0.0.1", "localhost", "tauri.localhost", "ipc.localhost"];
/**
 * What WebView2 is started with. No address outside this computer resolves, so
 * the tests never depend on the internet or reach it.
 *
 * WebView2 ignores these from the environment when the app runs as
 * administrator. CI does, so it sets the same value as a policy.
 */
export const BROWSER_ARGUMENTS = [
  "--remote-debugging-port=0",
  // Without these an off-screen window stops drawing and running.
  "--disable-features=CalculateNativeWinOcclusion",
  "--disable-backgrounding-occluded-windows",
  `--host-resolver-rules="${["MAP * ~NOTFOUND", ...LOCAL.map((host) => `EXCLUDE ${host}`)].join(" , ")}"`,
].join(" ");

/** For checks against real websites, which are never part of the suite. */
const ONLINE_ARGUMENTS = BROWSER_ARGUMENTS.replace(/ --host-resolver-rules=".*"/, "");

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

export async function connect(folder) {
  const file = join(folder, "EBWebView", "DevToolsActivePort");
  const port = () => existsSync(file) && readFileSync(file, "utf8").split("\n")[0];
  await until(
    port,
    "the debugging port, which stays closed when the app runs as administrator",
    30_000,
  );
  // Read again each time: a browser that restarts gets a new port.
  return until(
    () => chromium.connectOverCDP(`http://127.0.0.1:${port()}`, { timeout: 10_000 }),
    "a debugging connection",
    30_000,
  );
}

/** Whether a browser is there to be connected to. */
async function answers(folder) {
  const file = join(folder, "EBWebView", "DevToolsActivePort");
  if (!existsSync(file)) return false;
  const [port] = readFileSync(file, "utf8").split("\n");
  return fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2_000) })
    .then((response) => response.ok)
    .catch(() => false);
}

const PROFILES = ["ui", "pages", "build-view"];

/** WebView2 holds a lock on its folder until its last process has gone. */
function released(data) {
  return PROFILES.every((profile) => {
    try {
      rmSync(join(data, profile, "EBWebView", "lockfile"), { force: true });
      return true;
    } catch {
      return false;
    }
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
 * @param options.browser further WebView2 switches, such as a forced scale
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

  const exe = resolve(process.env.NAGI_EXE ?? join(repo, "src-tauri/target/release/nagi.exe"));
  if (!existsSync(exe)) {
    throw new Error("No app to test. Build it with `pnpm build`, or set NAGI_EXE to a built one.");
  }
  await until(() => released(data), "the last run's WebView2 to exit", 240_000);
  for (const profile of PROFILES) {
    rmSync(join(data, profile, "EBWebView", "DevToolsActivePort"), { force: true });
  }

  const log = openSync(join(output, "app.log"), "a");
  const child = spawn(exe, args, {
    env: environment(path, {
      // The other tests are about Nagi's own Build. Those of the service say where it is.
      ...(env.NAGI_BUILD_DIR ? {} : { NAGI_OLD_BUILD: "1" }),
      ...env,
      NAGI_DATA_DIR: data,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        // Whoever sits at this computer hears nothing of a test.
        [online ? ONLINE_ARGUMENTS : BROWSER_ARGUMENTS, sound ? "" : "--mute-audio", browser]
          .filter(Boolean)
          .join(" "),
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
    await until(() => released(data), "WebView2 to exit", 240_000);
  };
  const kill = async () => {
    child.kill();
    await gone;
    await ended();
  };

  try {
    await windowDo(child.pid, "back");
    browsers.push(await connect(join(data, "ui")));
    let ui = await until(() => browsers[0].contexts()[0]?.pages()[0], "the interface");
    ui.setDefaultTimeout(15_000);
    const errors = [];
    ui.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    ui.on("pageerror", (e) => errors.push(String(e)));
    await ui.waitForSelector(".gr, .sh, .user-chooser", { timeout: 45_000 });
    if (!welcome && (await ui.locator(".wl").count())) {
      await ui.getByRole("button", { name: /^Skip (all|setup)$/ }).click();
      await ui.waitForSelector(".gr:not(.wl)");
    }

    let pageBrowser;
    const pages = async () => {
      // Closing the last page ends its browser, and the next page starts another. Between
      // the two there are none.
      if (!pageBrowser?.isConnected()) {
        if (pageBrowser && !(await answers(join(data, "pages")))) return [];
        pageBrowser = await connect(join(data, "pages"));
        browsers.push(pageBrowser);
      }
      return pageBrowser.contexts().flatMap((context) => context.pages());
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
          const page = again.contexts()[0]?.pages()[0];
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
        // Several of these at once make the PC slow, and that is not what they look at.
        const slow = { timeout: 60_000 };
        await ui.getByRole("button", { name: `Resume ${name}`, exact: true }).click(slow);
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
      /** What the taskbar calls each window. */
      windowNames: async () => (await windowDo(child.pid, "list")).split(/\r?\n/),
      /** The interfaces of the windows beside the main one. */
      others: () =>
        browsers[0]
          .contexts()[0]
          .pages()
          .filter((page) => page !== ui),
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
