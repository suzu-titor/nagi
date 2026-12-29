// Settings changes what the browser does, and keeps it over a restart. Downloads go
// to a folder of the test's own, and the computer's default browser is only read.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { powershell, sleep, until } from "./app.mjs";
import { CHROMIUM } from "./engine.mjs";
import { part } from "./part.mjs";

/** Pages with a question about notifications and a file to download. */
async function localSite() {
  const server = createServer((req, res) => {
    const name = req.url.slice(1).replace(/\W+/g, "-") || "page";
    if (name.startsWith("file-")) {
      res.writeHead(200, {
        "content-type": "text/csv",
        "content-disposition": `attachment; filename="${name}.csv"`,
      });
      return res.end("a,b\n1,2\n");
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><title>${name}</title><h1>${name}</h1>
<button onclick="Notification.requestPermission().then((r) => (out.textContent = r))">ask</button>
<p id="out"></p><a href="/file-${name}">file</a>`);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, at: (name) => `${base}/${name}`, close: () => server.close() };
}

const OWN = "https://search.invalid/find?q=%s";

const keepCookie = (tab) =>
  tab.evaluate(() => {
    // biome-ignore lint/suspicious/noDocumentCookie: the simplest way a page keeps one
    document.cookie = "kept=1; max-age=3600";
  });

/** The pages and interface of this run only, told apart by their data folder. */
async function webviews({ data, app }) {
  const filter = CHROMIUM ? `"ParentProcessId=${app.pid}"` : `"Name='msedgewebview2.exe'"`;
  const script = `ConvertTo-Json -Compress @(Get-CimInstance Win32_Process -Filter ${filter} |
    Where-Object { $_.CommandLine -like '*${CHROMIUM ? "--type=" : data}*' } |
    ForEach-Object { @{ mb = [int]($_.WorkingSetSize / 1MB); line = $_.CommandLine } })`;
  return JSON.parse((await powershell(["-Command", script])) || "[]");
}

part("settings", async ({ run, ui, step }) => {
  const web = await localSite();
  const downloads = run.folder("downloads", {});
  let project;

  const page = () => ui.page();
  const load = () => run.app.invoke("settings_load");
  const saved = (test, what) => until(async () => test(await load()), what);
  const tabs = () => run.app.invoke("tab_list", { workspaceId: project.id });
  const history = async () =>
    (await run.app.invoke("history_list", { limit: 100 })).entries.map((e) => e.url);
  const visited = async (url) => until(async () => (await history()).includes(url), `${url} kept`);
  const go = async (name) => {
    await ui.closeSettings();
    return ui.go(web.at(name));
  };
  const newTab = async () => {
    await ui.closeSettings();
    const before = (await tabs()).length;
    await ui.button("New tab").first().click();
    await until(async () => (await tabs()).length > before, "a new tab");
  };
  const oneMoreTab = async (press) => {
    const before = (await tabs()).length;
    await press();
    await until(async () => (await tabs()).length === before + 1, "a new tab", 5_000);
  };
  /** A real Windows key press in the page's own window, as a changed key has to work. */
  const pressInPage = async (name, key) => {
    const tab = (await tabs()).find((t) => t.url === web.at(name));
    await run.app.invoke("browser_focus", { id: tab.id });
    const args = ["-File", join(import.meta.dirname, "key.ps1")];
    args.push("-ProcessId", String(run.app.child.pid), "-Key", String(key), "-Data", run.data);
    if (CHROMIUM) args.push("-OwnChromium");
    assert.equal(await powershell(args), "1", "the page's window was not found");
  };
  const sentTo = (words) =>
    until(
      async () => (await tabs()).some((t) => t.url === OWN.replace("%s", words)),
      `a search for ${words} at the person's own engine`,
    );
  /** The rows the address bar offers for what is typed, after they have had time to come. */
  const offered = async (words) => {
    await ui.closeSettings();
    await ui.address().click();
    await ui.address().fill("");
    await ui.address().pressSequentially(words);
    await sleep(700);
    const rows = await page().getByRole("option").allInnerTexts();
    for (let i = 0; i < 3; i += 1) await page().keyboard.press("Escape");
    return rows.join(" | ");
  };
  const download = async (name) => {
    const tab = await go(name);
    // The test driver catches downloads itself unless it is told to leave them alone.
    const session = await tab.context().browser().newBrowserCDPSession();
    await session.send("Browser.setDownloadBehavior", { behavior: "default" });
    await tab.getByRole("link", { name: "file" }).click();
    return join(downloads, `file-${name}.csv`);
  };

  await step("downloads are sent to the test's own folder before anything runs", async () => {
    await run.start({ agent: false });
    const settings = await load();
    const general = { ...settings.general, downloads };
    await run.app.invoke("settings_save", { settings: { ...settings, general } });
    await page().reload();
    project = await ui.openSample();
  });

  await step("every category has something in it, and the default browser is told", async () => {
    await page().keyboard.press("Control+,");
    const nav = page().getByRole("navigation", { name: "Settings categories" });
    for (const name of await nav.getByRole("button").allTextContents()) {
      const shown = await ui.settings(name);
      const controls = shown.locator("button, select, input");
      assert.ok((await controls.count()) > 0, `${name} is empty`);
    }
    const status = await run.app.invoke("default_browser_status");
    const text = await (await ui.settings("General")).innerText();
    assert.equal(text.includes("Nagi opens links"), status.isDefault, text);
  });

  await step("an own search engine takes searches, by default and by its keyword", async () => {
    let shown = await ui.settings("Search");
    await ui.button("Add a search engine", shown).click();
    const dialog = page().getByRole("dialog", { name: /search engine/i });
    await dialog.getByLabel("Search address", { exact: true }).fill(OWN);
    await dialog.getByLabel("Name", { exact: true }).fill("Local");
    await dialog.getByLabel("Keyword", { exact: true }).fill("w");
    await ui.button("Add engine", dialog).click();
    await ui.choose("Search", "Search with", "Local");
    await saved((s) => s.searchUrl === OWN, "the engine to be the default");
    await ui.closeSettings();
    await ui.address().fill("tide times");
    await page().keyboard.press("Enter");
    await sentTo("tide%20times");

    await ui.choose("Search", "Search with", "DuckDuckGo");
    await ui.closeSettings();
    await ui.address().fill("");
    await ui.address().pressSequentially("w moon");
    await page().locator(".sh-address-engine").waitFor();
    await page().keyboard.press("Enter");
    await sentTo("moon");

    // Typed before the new tab has arrived, the keyword goes with it.
    await page().keyboard.press("Control+t");
    await page().keyboard.type("w kelp", { delay: 5 });
    await page().locator(".nt-search .sh-address-engine").waitFor();
    await page().keyboard.press("Enter");
    await sentTo("kelp");
    shown = await ui.settings("Search");
    await shown.getByRole("combobox", { name: "Search with" }).selectOption({ label: "Local" });
  });

  await step("history and each kind of suggestion can be turned off", async () => {
    const read = async (name) => {
      await go(name);
      await visited(web.at(name));
    };
    // One page that is only visited, one that is bookmarked and one that stays open.
    await read("gone");
    await read("alpha");
    await ui.button("Bookmark this page").click();
    await read("zeta");
    await newTab();
    await read("delta");
    await newTab();
    await ui.setSwitch("Privacy and security", "Keep history", false);
    await go("unkept");
    await sleep(800);
    assert.ok(!(await history()).includes(web.at("unkept")), "a visit was kept while off");
    await ui.setSwitch("Privacy and security", "Keep history", true);

    for (const [name, words, row] of [
      ["History", "gone", "History"],
      ["Open tabs", "delta", "Open tab"],
      ["Bookmarks and saved sites", "alpha", "Bookmark"],
    ]) {
      await until(async () => (await offered(words)).includes(row), `${row} to be offered`);
      await ui.setSwitch("Search", name, false);
      assert.ok(!(await offered(words)).includes(row), `${row} is offered while off`);
      await ui.setSwitch("Search", name, true);
    }
  });

  await step("downloads land in the chosen folder, or ask first", async () => {
    const shown = await ui.settings("General");
    await shown.getByText(downloads).waitFor();
    const file = await download("first");
    await until(() => existsSync(file), "the file in the chosen folder");
    await page()
      .getByRole("button", { name: /^Downloads/ })
      .click();
    await page().getByRole("dialog", { name: "Downloads" }).getByText("file-first.csv").waitFor();
    await page().keyboard.press("Escape");

    await ui.setSwitch("General", "Ask where to save each file", true);
    await saved((s) => s.general.askWhereToSave, "asking");
    const asked = await download("asked");
    assert.match(await ui.answerDialog(), /save/i);
    await sleep(500);
    assert.ok(!existsSync(asked), "saved without an answer");
    await ui.setSwitch("General", "Ask where to save each file", false);
  });

  await step("a site's permission is asked, listed and taken back", async () => {
    const first = await go("permit");
    await first.getByRole("button", { name: "ask" }).click();
    const card = page().getByRole("alertdialog");
    await card.waitFor();
    // The card ignores a click that arrives as it appears.
    await sleep(800);
    await ui.button("Allow", card).click();
    await until(async () => (await first.textContent("#out")) === "granted", "the answer");
    const shown = await ui.settings("Privacy and security");
    await ui.button("Manage", shown).click();
    const choice = page().getByRole("combobox", { name: `Notifications for ${web.base}` });
    await choice.selectOption({ label: "Block" });
    await sleep(500);
    const second = await go("permit2");
    await second.getByRole("button", { name: "ask" }).click();
    await until(async () => (await second.textContent("#out")) === "denied", "a refusal");
    assert.equal(await card.count(), 0, "it asked again");
  });

  await step("tracking, the history page and clearing do what they say", async () => {
    // Chromium has no such levels, and Nagi offers what it has instead.
    if (!CHROMIUM) {
      await ui.choose("Privacy and security", "Tracking prevention", "Strict");
      await until(
        async () => (await run.app.invoke("privacy_tracking_get")) === "strict",
        "the pages' own setting",
      );
    }

    await go("north");
    await visited(web.at("north"));
    let shown = await ui.settings("Privacy and security");
    await ui.button("Show history", shown).click();
    const list = page().getByRole("region", { name: "History" });
    await list.getByRole("searchbox", { name: "Search history" }).fill("north");
    await until(async () => (await list.getByRole("listitem").count()) === 1, "one match");
    await list.getByRole("button", { name: /^Remove north/ }).click();
    await until(async () => !(await history()).includes(web.at("north")), "north to go");

    const tab = await go("cookie");
    await keepCookie(tab);
    shown = await ui.settings("Privacy and security");
    await ui.button("Clear…", shown).click();
    await page().getByRole("combobox", { name: "Time" }).selectOption({ label: "Everything" });
    // Not looked at here, and by far the slowest part to clear.
    await page()
      .getByRole("checkbox", { name: /^Cached files/ })
      .uncheck();
    await ui.button("Clear").click();
    // It closes when everything is gone, which can take a while on a busy computer.
    const clearing = page().getByRole("dialog", { name: "Clear browsing data" });
    await clearing.waitFor({ state: "detached", timeout: 60_000 });
    assert.deepEqual(await history(), []);
    const after = await go("cookie2");
    assert.equal(await after.evaluate(() => document.cookie), "");
  });

  await step("pinned sites, shortcuts and the new tab page follow", async () => {
    for (const [category, add, name] of [
      ["General", "Pin a site", "Pinned one"],
      ["New tab", "Add shortcut", "Short one"],
    ]) {
      const shown = await ui.settings(category);
      await ui.button(add, shown).click();
      const dialog = page().getByRole("dialog").last();
      await dialog.getByLabel("Address", { exact: true }).fill(web.at("kept-site"));
      await dialog.getByLabel("Name", { exact: true }).fill(name);
      await page().keyboard.press("Enter");
    }
    await ui.closeSettings();
    await page()
      .getByRole("button", { name: /Pinned one/ })
      .first()
      .waitFor();
    await newTab();
    await page().getByRole("list", { name: "Favourite sites" }).getByText("Short one").waitFor();
    const clock = page().getByRole("region", { name: "Clock" });
    await clock.waitFor();
    await ui.setSwitch("New tab", "Clock", false);
    await ui.closeSettings();
    await clock.waitFor({ state: "detached" });
    const shown = await ui.settings("New tab");
    await ui.button("Reset new tab page", shown).click();
    await ui.closeSettings();
    await clock.waitFor();
  });

  await step("changed keys and the app rail answer in the window and in a page", async () => {
    const shown = await ui.settings("Keyboard");
    await ui.button("Change the keys for New tab", shown).click();
    await page().keyboard.press("F8");
    await saved((s) => s.keys.newTab === "f8", "the new key");
    await ui.button("Change the keys for Show or hide the app rail", shown).click();
    await page().keyboard.press("F7");
    await saved((s) => s.keys.appRail === "f7", "the new rail key");

    const rail = page().getByRole("navigation", { name: "Apps" });
    await ui.setSwitch("Applications", "Show the app rail", true);
    await ui.choose("Applications", "Side of the window", "Right");
    await ui.closeSettings();
    await rail.waitFor();
    const { x } = await rail.boundingBox();
    assert.ok(x > (await page().evaluate(() => innerWidth)) / 2, "the rail is not on the right");

    await go("keys");
    const before = (await tabs()).length;
    await page().keyboard.press("Control+t");
    await sleep(500);
    assert.equal((await tabs()).length, before, "the old key still works");
    await pressInPage("keys", 0x76);
    await rail.waitFor({ state: "detached", timeout: 5_000 });
    await page().keyboard.press("F7");
    await rail.waitFor();
    await oneMoreTab(() => pressInPage("keys", 0x77));
    await oneMoreTab(() => page().keyboard.press("F8"));
  });

  await step("a hidden tab gives memory back when asked to", async () => {
    const total = async () => (await webviews(run)).reduce((sum, p) => sum + p.mb, 0);
    await ui.setSwitch("Performance", "Use less memory for hidden tabs", true);
    await newTab();
    const tab = await go("heavy");
    await tab.evaluate(() => {
      window.heavy = Array.from({ length: 40 }, (_, i) => new Array(1_000_000).fill(i + 0.5));
    });
    await sleep(1_500);
    const before = await total();
    await newTab();
    await until(async () => before - (await total()) > 150, `less than ${before} MB`, 20_000);
  });

  let choices;
  let settings;
  await step("choices for the next start are made", async () => {
    await ui.choose("Layout", "Tabs", "Along the top");
    await ui.setSwitch("Layout", "Split view button", false);
    await ui.closeSettings();
    await page().locator(".sh-strip").waitFor();
    assert.equal(await ui.button("Split view").count(), 0);
    await ui.setSwitch("Search", "History", false);
    await ui.setSwitch("Search", "Open tabs", false);
    await ui.setSwitch("General", "Ask where to save each file", true);
    await ui.setSwitch("General", "Bring back open tabs", false);
    await ui.choose("General", "When Nagi opens", "Continue where you left off");
    await ui.choose("Performance", "Put background tabs to sleep", "After 15 minutes");
    await ui.setSwitch("Performance", "Use hardware acceleration", false);
    await ui.button("Restart now", await ui.settings("Performance")).waitFor();
    await ui.setSwitch("Privacy and security", "Clear when Nagi closes", true);
    const tab = await go("leaving");
    await keepCookie(tab);
    choices = await ui.choices();
    settings = await load();
    await ui.closeSettings();
  });

  await step("every choice is still there, and still works, after a restart", async () => {
    await run.close();
    await run.start({ agent: false });
    await page().waitForSelector(".sh");
    assert.deepEqual(await load(), settings);
    assert.deepEqual(await ui.choices(), choices);
    await ui.closeSettings();
    assert.ok((await tabs()).filter((t) => !t.pinned).length <= 1, "tabs were brought back");
    const lines = (await webviews(run)).map((p) => p.line);
    assert.ok(
      lines.some((line) => line.includes("--disable-gpu")),
      "GPU in use",
    );
    assert.equal(await ui.button("Split view").count(), 0);
    await page().locator(".sh-strip").waitFor();

    assert.deepEqual(await history(), [], "history was kept past closing");
    const tab = await go("back");
    assert.equal(await tab.evaluate(() => document.cookie), "", "a cookie was kept");
    await ui.setSwitch("Privacy and security", "Clear when Nagi closes", false);
    await ui.closeSettings();
    await ui.address().fill("after restart");
    await page().keyboard.press("Enter");
    await sentTo("after%20restart");
    await go("keys-again");
    await oneMoreTab(() => pressInPage("keys-again", 0x77));
    assert.ok(!(await offered("keys-again")).includes("History"), "history is offered");

    await go("asked-again");
    const file = await download("asked-later");
    assert.match(await ui.answerDialog(), /save/i);
    assert.ok(!existsSync(file));
    const permitted = await go("permit3");
    await permitted.getByRole("button", { name: "ask" }).click();
    await until(async () => (await permitted.textContent("#out")) === "denied", "a refusal");

    const shown = await ui.settings("Keyboard");
    await ui.button("Reset all shortcuts", shown).click();
    await saved((s) => Object.keys(s.keys).length === 0, "the usual keys");
    await ui.closeSettings();
    await oneMoreTab(() => page().keyboard.press("Control+t"));
  });

  await step("an old visit goes when history is kept for less time", async () => {
    await go("old");
    await visited(web.at("old"));
    await run.close();
    const file = readdirSync(run.data).find((f) => /\.(db|sqlite3?)$/.test(f));
    const db = new DatabaseSync(join(run.data, file));
    const aged = Date.now() - 30 * 86_400_000;
    db.prepare("UPDATE history SET visited_at = ? WHERE url = ?").run(aged, web.at("old"));
    db.close();
    await run.start({ agent: false });
    await page().waitForSelector(".sh");
    assert.ok((await history()).includes(web.at("old")), "gone before it was asked");
    await ui.choose("Privacy and security", "Keep it for", "A week");
    await until(async () => !(await history()).includes(web.at("old")), "the old visit to go");
  });
  web.close();
});
