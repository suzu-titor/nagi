// The browser engine of the app under test, seen from outside. Nagi with WebView2 has one
// browser for the interface and one for the pages, and each writes down its debugging port.
// Nagi on its own Chromium has one browser for everything and is told a port.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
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

let port;
function freePort() {
  return new Promise((done, fail) => {
    const server = createServer().once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

/** What the engine is started with. */
export async function engineEnvironment({ online, sound, browser }) {
  // Whoever sits at this computer hears nothing of a test.
  const more = [...AWAKE, ...(sound ? [] : ["--mute-audio"]), ...browser.split(" ")].filter(
    Boolean,
  );
  if (CHROMIUM) {
    port ??= await freePort();
    const all = [`--remote-debugging-port=${port}`, ...more];
    if (!online) all.push(`--host-resolver-rules=${RESOLVER}`);
    return { NAGI_CHROMIUM_ARGUMENTS: JSON.stringify(all) };
  }
  const all = online ? "--remote-debugging-port=0" : BROWSER_ARGUMENTS;
  return { WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: [all, ...more].join(" ") };
}

const portFile = (folder) => join(folder, "EBWebView", "DevToolsActivePort");
const portOf = (folder) => {
  if (CHROMIUM) return port;
  return existsSync(portFile(folder)) && readFileSync(portFile(folder), "utf8").split("\n")[0];
};

/**
 * Where a browser is spoken to. A Nagi that follows another one can find its port still taken, and
 * Chromium then takes the same one on the other address of this computer.
 */
async function address(folder) {
  const first = `http://127.0.0.1:${portOf(folder)}`;
  if (!CHROMIUM) return first;
  const second = `http://[::1]:${port}`;
  const shows = async (at) => {
    const answer = await fetch(`${at}/json/list`, { signal: AbortSignal.timeout(2_000) });
    if (!(await answer.json()).some(({ url }) => isInterface(url))) throw new Error("nobody");
    return at;
  };
  return Promise.any([first, second].map(shows)).catch(() => first);
}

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
  return until(
    async () => chromium.connectOverCDP(await address(folder), options),
    "a debugging connection",
    30_000,
  );
}

/** Whether a browser is there to be connected to. */
export async function answers(folder) {
  if (!portOf(folder)) return false;
  return fetch(`${await address(folder)}/json/version`, {
    signal: AbortSignal.timeout(2_000),
  })
    .then((response) => response.ok)
    .catch(() => false);
}

/** Every page the engine itself knows of in one profile. Playwright misses some new windows. */
export async function targets(folder) {
  const list = await (await fetch(`${await address(folder)}/json/list`)).json();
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
async function open() {
  const list = await (await fetch(`${await address()}/json/list`)).json();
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
      let now = await open();
      if (now.pages !== known || !browser?.isConnected()) {
        // A frame that is just being made when somebody connects is left waiting for them.
        for (let quiet = 0; quiet < 4; quiet += 1) {
          await sleep(250);
          const next = await open();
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
  const folders = CHROMIUM ? ["chromium"] : ["ui/EBWebView", "pages/EBWebView"];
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
  for (const profile of ["ui", "pages"]) rmSync(portFile(join(data, profile)), { force: true });
}
