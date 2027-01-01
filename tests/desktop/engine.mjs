// The browser engine of the app under test, seen from outside. Nagi with WebView2 has one
// browser for the interface and one for the pages, and each writes down its debugging port.
// Nagi on its own Chromium has one browser for everything.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { sleep, until } from "./app.mjs";

export const exe = resolve(
  process.env.NAGI_EXE ?? join(import.meta.dirname, "../../src-tauri/target/release/nagi.exe"),
);
export const CHROMIUM = existsSync(join(dirname(exe), "libcef.dll"));

const LOCAL = ["127.0.0.1", "localhost", "tauri.localhost", "ipc.localhost"];
/** No address outside this computer resolves, so no test depends on the internet or reaches it. */
const RESOLVER = ["MAP * ~NOTFOUND", ...LOCAL.map((host) => `EXCLUDE ${host}`)].join(" , ");
// Without these an off-screen window stops drawing and running.
const AWAKE = [
  "--disable-features=CalculateNativeWinOcclusion",
  "--disable-backgrounding-occluded-windows",
];

/** What CI sets as a policy, since WebView2 ignores the environment of an administrator. */
export const BROWSER_ARGUMENTS = [
  "--remote-debugging-port=0",
  ...AWAKE,
  `--host-resolver-rules="${RESOLVER}"`,
].join(" ");

/** What the engine is started with. */
export function engineEnvironment({ online, sound, browser }) {
  // Whoever sits at this computer hears nothing of a test.
  const more = [sound ? "" : "--mute-audio", browser].filter(Boolean);
  if (CHROMIUM) {
    const all = ["--remote-debugging-port=0", ...AWAKE, ...more.flatMap((arg) => arg.split(" "))];
    if (!online) all.push(`--host-resolver-rules=${RESOLVER}`);
    return { NAGI_CHROMIUM_ARGUMENTS: JSON.stringify(all) };
  }
  // A second --disable-features would undo the SmartScreen setting Nagi adds to the first.
  const all = online ? ["--remote-debugging-port=0", ...AWAKE].join(" ") : BROWSER_ARGUMENTS;
  return { WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: [all, ...more].join(" ") };
}

/** Where the engine of a profile writes its port down. All profiles of one Chromium share one. */
function portFile(folder) {
  if (!CHROMIUM) return join(folder, "EBWebView", "DevToolsActivePort");
  for (let at = dirname(folder); ; at = dirname(at)) {
    const own = join(at, "chromium");
    if (existsSync(own) || at === dirname(at)) return join(own, "DevToolsActivePort");
  }
}
const portOf = (folder) =>
  existsSync(portFile(folder)) && readFileSync(portFile(folder), "utf8").split("\n")[0];

/** Connects to the browser of one profile, the folder "ui" or "pages". */
export async function connect(folder) {
  await until(
    () => portOf(folder),
    "the debugging port, which stays closed when the app runs as administrator",
    30_000,
  );
  // Without `noDefaults` Playwright takes downloads for itself, away from Nagi.
  const options = { timeout: 10_000, ...(CHROMIUM ? { noDefaults: true } : {}) };
  // Read again each time: a browser that restarts gets a new port.
  const browser = await until(
    () => chromium.connectOverCDP(`http://127.0.0.1:${portOf(folder)}`, options),
    "a debugging connection",
    30_000,
  );
  // Here every connection sees every page, and Playwright waves away a question of a page that
  // nobody on its own connection listens for. So whoever does listen gets the time to answer.
  if (CHROMIUM) {
    for (const context of browser.contexts())
      context.on("dialog", (one) => setTimeout(() => one.dismiss().catch(() => {}), 5_000).unref());
  }
  return browser;
}

/** Whether a browser is there to be connected to. */
export async function answers(folder) {
  if (!portOf(folder)) return false;
  return fetch(`http://127.0.0.1:${portOf(folder)}/json/version`, {
    signal: AbortSignal.timeout(2_000),
  })
    .then((response) => response.ok)
    .catch(() => false);
}

/** Every page the engine itself knows of in one profile. Playwright misses some new windows. */
export async function targets(folder) {
  const list = await (await fetch(`http://127.0.0.1:${portOf(folder)}/json/list`)).json();
  return list.filter((target) => target.type === "page" && !(CHROMIUM && isInterface(target.url)));
}

const isInterface = (url) => /^https?:\/\/tauri\.localhost/.test(url);
const all = (browser) => browser.contexts().flatMap((context) => context.pages());

/** The interfaces among what a connection to "ui" shows, or the pages of one to "pages". */
export const interfacesIn = (browser) =>
  all(browser).filter((page) => !CHROMIUM || isInterface(page.url()));
export const pagesIn = (browser) =>
  all(browser).filter((page) => !CHROMIUM || !isInterface(page.url()));

/** What is open in Nagi's own Chromium: which pages, and all there is to see of them. */
async function open(folder) {
  const list = await (await fetch(`http://127.0.0.1:${portOf(folder)}/json/list`)).json();
  const seen = ({ id, type, url, title }) => [id, type, url, title].join(" ");
  const pages = list.filter((target) => target.type === "page");
  return { pages: pages.map((target) => target.id).join(), all: list.map(seen).join() };
}

/**
 * Connects again when that is the only way to hear of new pages: Chromium announces just those
 * that are open when a connection starts.
 */
export function following(folder, keep) {
  let browser;
  let known;
  return async () => {
    if (CHROMIUM) {
      let now = await open(folder);
      if (now.pages !== known || !browser?.isConnected()) {
        // A frame that is just being made when somebody connects is left waiting for them.
        for (let quiet = 0; quiet < 4; quiet += 1) {
          await sleep(250);
          const next = await open(folder);
          if (next.all !== now.all) quiet = -1;
          now = next;
        }
        browser = keep(await connect(folder));
        known = now.pages;
      }
      return browser;
    }
    // Closing the last page ends its browser, and the next page starts another. Between the two
    // there are none.
    if (!browser?.isConnected()) {
      if (browser && !(await answers(folder))) return null;
      browser = keep(await connect(folder));
    }
    return browser;
  };
}

/** Asked of the page itself: a connection made while it loads can miss the moment. */
export const loaded = (page) =>
  page.waitForFunction(() => document.readyState === "complete", null, { polling: 100 });

/** The engine holds a lock on its folder until its last process has gone. */
export function released(data) {
  const folders = CHROMIUM
    ? ["chromium"]
    : ["ui/EBWebView", "pages/EBWebView", "build-view/EBWebView"];
  return folders.every((folder) => {
    try {
      rmSync(join(data, folder, "lockfile"), { force: true });
      return true;
    } catch {
      return false;
    }
  });
}

/** An old port would be taken for the next one. */
export function forgetPort(data) {
  for (const profile of ["ui", "pages", "build-view"])
    rmSync(portFile(join(data, profile)), { force: true });
}
