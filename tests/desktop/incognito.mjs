// Incognito windows in the real app: what a site keeps in one is not seen in the others, it is
// gone with the last of them, and no file of Nagi's ever has the name of what was opened. The
// files are searched as they lie on the disk, also after Nagi was killed.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { until } from "./app.mjs";
import { CHROMIUM, connect, loaded, pagesIn } from "./engine.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";
import { windowsOf } from "./windowing.mjs";

/** In the address, the title, the cookie and the storage of what is opened in private. */
const SECRET = `kelpforest${Date.now()}`;
/** The same for a page of the ordinary window, which does leave traces. */
const PLAIN = `sandbank${Date.now()}`;

/** Remembers which cookies came with each address. */
async function site() {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push({ url: req.url, cookie: req.headers.cookie ?? "" });
    const { pathname, searchParams } = new URL(req.url, "http://localhost");
    if (pathname.endsWith("/file")) {
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-disposition": 'attachment; filename="tides.bin"',
      });
      return res.end("tides");
    }
    if (pathname === "/favicon.ico") return res.writeHead(404).end();
    const keep = searchParams.get("keep");
    const cookie = keep ? { "set-cookie": `${keep}=${keep}; Max-Age=86400; Path=/` } : {};
    res.writeHead(200, {
      ...{ "content-type": "text/html; charset=utf-8", "cache-control": "max-age=86400" },
      ...cookie,
    });
    const title = pathname.slice(1).replace("/", " ");
    res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title>
<h1>${title}</h1><p><a href="/${title}/inside">Go on</a></p>
<p><a href="/${title}/beside" target="_blank">Open beside</a></p>
<p><button onclick="window.open('/${title}/popup')">Open a window</button></p>
<p><a href="/${title}/file">Get the file</a></p>
<script>${keep ? `localStorage.setItem("${keep}", "${keep}")` : ""}</script></html>`);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  return {
    seen,
    at: (path) => `http://127.0.0.1:${server.address().port}/${path}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** Every file under a folder that has these words in it, as one or two bytes a letter. */
function filesWith(folder, words) {
  const forms = [Buffer.from(words, "utf8"), Buffer.from(words, "utf16le")];
  const found = [];
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.name.includes(words)) found.push(path);
    if (!entry.isFile()) continue;
    const bytes = readFileSync(path);
    if (forms.some((form) => bytes.includes(form))) found.push(path);
  }
  return found;
}

part("incognito", async ({ run, ui, step }) => {
  const web = await site();
  const main = () => ui.page();
  const { windows, list, titles } = windowsOf(run);
  const root = join(run.data, "incognito");
  /** WebView2 needs a folder for a private profile. Chromium has it in memory only. */
  const sessions = () => (existsSync(root) ? readdirSync(root) : []);
  /** The interfaces of the incognito windows. */
  const interfaces = async () => {
    const all = [];
    for (const page of await run.app.others())
      if (await page.locator(".in").count()) all.push(page);
    return all;
  };
  const opened = (count = 1) =>
    until(async () => {
      const all = await interfaces();
      for (const page of all) await page.locator(".in .sb-row").first().waitFor();
      return all.length === count && all;
    }, `${count} incognito windows`);
  const field = (page) => page.getByRole("textbox", { name: "Address" });
  const tabs = (page) => list(page).locator(".sb-row-main");
  let browser;
  const held = [];
  /** A web page of the private profile. */
  const page = (path) =>
    until(async () => {
      // Chromium announces no page that opens after the connection was made. Pages found with
      // an earlier one go on being used.
      if (CHROMIUM && browser) {
        held.push(browser);
        browser = undefined;
      }
      if (!browser?.isConnected()) {
        // WebView2 writes its port in the session folder, created after the first navigation.
        const session = CHROMIUM ? "" : sessions()[0];
        if (session === undefined) return;
        browser = await connect(join(root, session));
      }
      const all = pagesIn(browser);
      return all.find((p) => p.url() === web.at(path));
    }, `the private page ${path}`);
  const go = async (from, path) => {
    await field(from).fill(web.at(path));
    await field(from).press("Enter");
    const shown = await page(path);
    await loaded(shown);
    return shown;
  };
  const kept = (shown) => shown.evaluate(() => [document.cookie, Object.keys(localStorage).join()]);
  const cookieAt = (path) => web.seen.findLast((r) => r.url === `/${path}`)?.cookie;
  /** Closes the incognito windows, and waits for what they had to go. */
  const closeAll = async () => {
    for (const _ of await interfaces()) await run.app.closeWindow("Incognito - nagi");
    await windows();
    await until(() => sessions().length === 0, "the private profile to be deleted", 90_000);
    browser = undefined;
  };

  /** Searches Nagi's folder once the browsers that wrote in it have let go of their files. */
  const traces = (words) =>
    until(() => ({ found: filesWith(run.data, words) }), "the browser to end", 90_000).then(
      ({ found }) => found,
    );

  try {
    await step("a window opens with the keys, and shows nothing of the ordinary one", async () => {
      await run.start({ agent: false });
      await ui.openSample();
      const settings = await run.app.invoke("settings_load");
      const downloads = join(run.root, "downloads");
      mkdirSync(downloads);
      settings.general = { ...settings.general, downloads, askWhereToSave: false };
      await run.app.invoke("settings_save", { settings });
      const shown = await ui.go(web.at(`${PLAIN}?keep=${PLAIN}`));
      assert.deepEqual(await kept(shown), [`${PLAIN}=${PLAIN}`, PLAIN]);

      await main().keyboard.press("Control+Shift+n");
      const [own] = await opened();
      await windows("Incognito");
      await own.getByRole("heading", { name: "This window forgets" }).waitFor();
      await run.app.screenshot(`${run.output}/start.png`, "Incognito - nagi");
      assert.deepEqual(sessions(), [], "no browser starts for an empty tab");
      const secret = await go(own, `${SECRET}?keep=${SECRET}`);
      assert.deepEqual(await kept(secret), [`${SECRET}=${SECRET}`, SECRET]);
      assert.equal(cookieAt(`${SECRET}?keep=${SECRET}`), "");
      await until(async () => (await tabs(own).first().innerText()).includes(SECRET), "its title");
      await until(() => secret.evaluate(() => innerWidth > 500 && innerHeight > 300), "its place");
      await run.app.screenshot(`${run.output}/page.png`, "Incognito - nagi");
      assert.equal(sessions().length, CHROMIUM ? 0 : 1);
    });

    await step("the ordinary window sees nothing of it either", async () => {
      const again = await ui.go(web.at(`${PLAIN}/again`));
      assert.equal(cookieAt(`${PLAIN}/again`), `${PLAIN}=${PLAIN}`);
      assert.deepEqual(await kept(again), [`${PLAIN}=${PLAIN}`, PLAIN]);
      assert.equal((await titles(main())).length, 1);
    });

    await step("no window can reach into another's private pages, and no page can", async () => {
      const [beside] = await run.app.others();
      const id = `private-${await beside.evaluate(() => window.__TAURI_INTERNALS__.metadata.currentWindow.label)}-1`;
      const from = (page) =>
        page.evaluate(
          (id) =>
            Promise.race([
              window.__TAURI_INTERNALS__
                ?.invoke("incognito_page", { id, action: { kind: "snapshot" } })
                .then(
                  () => "answered",
                  () => "refused",
                ) ?? "refused",
              // On Chromium nothing of Nagi hears a page, so nothing refuses it either.
              new Promise((done) => setTimeout(done, 5_000, "refused")),
            ]),
          id,
        );
      assert.equal(await from(beside), "answered");
      assert.equal(await from(main()), "refused");
      assert.equal(await from(await page(`${SECRET}?keep=${SECRET}`)), "refused");
    });

    await step("what a page opens stays private, and only a click opens it", async () => {
      const [own] = await opened();
      const shown = await page(`${SECRET}?keep=${SECRET}`);
      await shown.getByText("Open beside").click();
      await loaded(await page(`${SECRET}/beside`));
      assert.equal(await tabs(own).count(), 2);
      await tabs(own).first().click();
      await until(() => shown.evaluate(() => document.visibilityState === "visible"), "it again");
      await shown.getByText("Open a window").click();
      await page(`${SECRET}/popup`);
      for (const path of ["beside", "popup"])
        assert.equal(cookieAt(`${SECRET}/${path}`), `${SECRET}=${SECRET}`);
      assert.equal(await tabs(own).count(), 3);
      assert.equal((await titles(main())).length, 1);
      await windows("Incognito");
    });

    await step("a link of an ordinary page opens in it from the right click", async () => {
      const [own] = await opened();
      const plain = await run.app.page((p) => p.url() === web.at(`${PLAIN}/again`), "the page");
      await plain.getByText("Go on").click({ button: "right" });
      await main().getByRole("menuitem", { name: "Open link in incognito window" }).click();
      const link = new URL(await plain.getByText("Go on").getAttribute("href"), plain.url());
      const path = decodeURI(link.pathname).slice(1);
      await page(encodeURI(path));
      assert.equal(cookieAt(encodeURI(path)), `${SECRET}=${SECRET}`);
      assert.equal(await tabs(own).count(), 4);
      await windows("Incognito");
    });

    await step("a menu lies over a picture of the page", async () => {
      const [own] = await opened();
      await loaded(await page(`${SECRET}/beside`));
      await own.getByRole("button", { name: "More", exact: true }).click();
      await own.getByRole("menuitem", { name: /^Zoom in/ }).waitFor();
      await own.locator(".browser-pane img").waitFor();
      await run.app.screenshot(`${run.output}/menu.png`, "Incognito - nagi");
      await own.getByRole("menuitem", { name: /^Zoom in/ }).click();
    });

    await step("a second window has the same session, until the last one closes", async () => {
      const [first] = await opened();
      await field(first).focus();
      await first.keyboard.press("Control+Shift+n");
      const second = (await opened(2)).find((own) => own !== first);
      await go(second, `${SECRET}/second`);
      assert.equal(cookieAt(`${SECRET}/second`), `${SECRET}=${SECRET}`);
      await second.getByRole("button", { name: "Close", exact: true }).click();
      const [left] = await opened(1);
      assert.equal(sessions().length, CHROMIUM ? 0 : 1);
      // A closed tab can be had back here, and only here.
      await tabs(left).nth(1).click({ button: "middle" });
      await until(async () => (await tabs(left).count()) === 3, "the tab to close");
      await field(left).focus();
      await left.keyboard.press("Control+Shift+t");
      await until(async () => (await tabs(left).count()) === 4, "it again");
      assert.equal(await run.app.invoke("incognito_open", { url: null }), null);
      await opened(2);
    });

    await step("a file is kept, and nothing says where it came from", async () => {
      const [own] = await opened(2);
      const shown = await go(own, `${SECRET}/files`);
      const link = shown.getByText("Get the file");
      // The test driver catches downloads itself, so it lets go and the page presses the link.
      await link.evaluate((a) => setTimeout(() => a.click(), 1_500));
      await Promise.all([browser, ...held.splice(0)].map((one) => one.close()));
      const file = join(run.root, "downloads", "tides.bin");
      await until(() => existsSync(file), "the file");
      assert.equal(readFileSync(file, "utf8"), "tides");
      await run.app.screenshot(`${run.output}/download.png`, "Incognito - nagi");
      assert.deepEqual(await run.app.invoke("downloads_list"), []);
    });

    await step("all of it is gone with the last window", async () => {
      await closeAll();
      await main().keyboard.press("Control+Shift+n");
      const [own] = await opened();
      const shown = await go(own, `${SECRET}/later`);
      assert.equal(cookieAt(`${SECRET}/later`), "");
      assert.deepEqual(await kept(shown), ["", ""]);
      await closeAll();
      noProblems(run);
    });

    await step("no file of Nagi's names what was opened", async () => {
      assert.equal(await run.close(), 0);
      assert.deepEqual(await traces(SECRET), []);
      assert.notDeepEqual(await traces(PLAIN), [], "the search does find what is kept");
    });

    await step("nothing comes back after Nagi was killed", async () => {
      await run.start({ agent: false });
      await run.app.invoke("incognito_open", { url: web.at(`${SECRET}?keep=${SECRET}`) });
      const [own] = await opened();
      await page(`${SECRET}?keep=${SECRET}`);
      await go(own, `${SECRET}/crash`);
      await browser.close();
      await run.kill();
      browser = undefined;
      assert.deepEqual(await traces(SECRET), []);
      await run.start({ agent: false });
      await windows();
      await until(() => sessions().length === 0, "what was left of it to be deleted", 90_000);
      const history = JSON.stringify(await run.app.invoke("workspace_list"));
      assert.ok(!history.includes(SECRET));
      assert.equal(await run.close(), 0);
      assert.deepEqual(await traces(SECRET), []);
    });
  } finally {
    for (const one of held) await one.close();
    web.close();
  }
});
