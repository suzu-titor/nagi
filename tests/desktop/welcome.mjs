// A first start: the 5-step welcome, living demo, what there is to bring, modes,
// sample project without Git, Ask discovery hint, narrow Settings, and replay.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

const NOW = Date.now();
/** Chrome counts microseconds from 1601. */
const chrome = (ms) => BigInt(ms + 11_644_473_600_000) * 1000n;

function madeUpBrowsers(root, docs) {
  const local = join(root, "local");
  const roaming = join(root, "roaming");
  const profile = join(local, "Google/Chrome/User Data/Default");
  const fox = join(roaming, "Mozilla/Firefox/Profiles/a.default");
  mkdirSync(profile, { recursive: true });
  mkdirSync(fox, { recursive: true });

  const link = (name, url) => ({
    ...{ type: "url", name, url, date_added: String(chrome(NOW - 86_400_000)) },
  });
  writeFileSync(
    join(profile, "Bookmarks"),
    JSON.stringify({
      roots: {
        bookmark_bar: {
          children: [
            link("Harbour guide", docs.guide),
            {
              ...{ type: "folder", name: "Kitchen" },
              children: [link("Lemon tart", "https://bread.example.com/tart")],
            },
            link("A script", "javascript:alert(1)"),
          ],
        },
        other: { children: [link("Night trains", "https://trains.example.net/night")] },
        synced: { children: [] },
      },
    }),
  );
  const visits = new DatabaseSync(join(profile, "History"));
  visits.exec(
    "CREATE TABLE urls(id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, last_visit_time INTEGER, hidden INTEGER DEFAULT 0)",
  );
  const add = visits.prepare(
    "INSERT INTO urls(url,title,visit_count,last_visit_time) VALUES(?,?,?,?)",
  );
  add.run("https://bread.example.com/slow", "Sourdough, slowly", 4, chrome(NOW - 3_600_000));
  add.run("https://old.example.com/", "Long ago", 1, chrome(NOW - 200 * 86_400_000));
  visits.close();

  writeFileSync(
    join(roaming, "Mozilla/Firefox/profiles.ini"),
    "[Profile0]\nName=default\nIsRelative=1\nPath=Profiles/a.default\n",
  );
  const places = new DatabaseSync(join(fox, "places.sqlite"));
  places.exec(`
    CREATE TABLE moz_places(id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, hidden INTEGER, last_visit_date INTEGER);
    CREATE TABLE moz_bookmarks(id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, position INTEGER, title TEXT, dateAdded INTEGER, guid TEXT);
    INSERT INTO moz_places VALUES(1,'https://fox.example.org/','Fox',1,0,0);
    INSERT INTO moz_bookmarks VALUES(1,2,NULL,0,0,'','0','root________'),(2,2,NULL,1,0,'toolbar',0,'toolbar_____'),(3,1,1,2,0,'Fox tracks',0,'aaaaaaaaaaaa');
  `);
  places.close();
  return { LOCALAPPDATA: local, APPDATA: roaming };
}

part("welcome", async ({ run, docs, ui, step }) => {
  const page = () => ui.page();
  const title = (words) => page().getByRole("heading", { level: 1, name: words, exact: true });
  const box = (name) => page().getByRole("checkbox", { name });
  let env;

  await step("first start opens with the living demo, calm line, and Skip all", async () => {
    env = { ...madeUpBrowsers(run.root, docs), NAGI_PLAIN_SAMPLE: "" };
    await run.start({ env, welcome: true });
    await title("Ask, research and build in one place").waitFor();
    await page().getByText("Nagi is the calm that comes when the wind drops at sea.").waitFor();
    await ui.button("Skip all").waitFor();
    // Living demo: Ask citation highlights, Research source switches, Build accepts change.
    await page().locator(".wl-demo-cite").click();
    await page().getByText("Passage highlighted on the page.").waitFor();
    await page().getByRole("radio", { name: "Research", exact: true }).click();
    await page()
      .getByRole("button", { name: /Storm surge notes/ })
      .click();
    await page().getByText("Weather effects").waitFor();
    await page().getByRole("radio", { name: "Build", exact: true }).click();
    await ui.button("Accept change").click();
    await page().getByText("Sill open 07:10 to 10:10", { exact: true }).waitFor();
    await run.shot("welcome-step1-demo");
    await ui.button("Begin").click();
    await title("Connect an assistant").waitFor();
  });

  await step("assistant step lists providers and can be skipped or walked back", async () => {
    await page().locator(".pr-rows").waitFor();
    await ui.button("Skip all").waitFor();
    await run.shot("welcome-step2-providers");
    await ui.button("Back").click();
    await title("Ask, research and build in one place").waitFor();
    await ui.button("Begin").click();
    await title("Connect an assistant").waitFor();
    await page()
      .getByRole("button", { name: /^(Continue|Skip for now)$/ })
      .click();
    await title("Bring things along").waitFor();
  });

  await step(
    "detected browsers import cleanly, and notes and passwords are in the open",
    async () => {
      assert.equal(await box(/Chrome/).isChecked(), true, "the one with the most in it");
      assert.equal(await box(/Firefox/).isChecked(), false);
      await page().getByText("3 bookmarks").waitFor();
      await box(/Firefox/).check();
      await run.shot("welcome-step3-bring");
      await ui.button("Bring browser data").click();
      await page()
        .getByText("4 bookmarks and 1 page of history are in Nagi now.", { exact: false })
        .waitFor();
      const marks = await run.app.invoke("bookmark_list", { workspaceId: null });
      const folder = (name) => marks.find((m) => m.title === name)?.folder;
      assert.deepEqual(folder("Lemon tart"), ["Kitchen"]);
      assert.deepEqual(folder("Fox tracks"), ["Firefox"]);
      assert.equal(folder("A script"), undefined, "an address that is no web page");
      const history = await run.app.invoke("history_list", {});
      assert.deepEqual(
        history.entries.map((e) => e.title),
        ["Sourdough, slowly"],
        "only as far back as Nagi keeps its own",
      );

      await ui.button(/: Notion$/).waitFor();
      await page().getByRole("radio", { name: /^Nagi/ }).check();
      await until(
        async () => (await run.app.invoke("settings_load")).privacy?.passwords === "nagi",
        "password choice saved",
      );
      await ui.button("Continue").click();
    },
  );

  await step("modes step creates a custom mode and persists across restart", async () => {
    await title("Your modes").waitFor();
    await page().locator(".wl-mode-name", { hasText: "Study" }).waitFor();
    await page().locator(".wl-mode-name", { hasText: "Work" }).waitFor();
    await ui.button("+ Personal").click();
    await page().getByText("Personal", { exact: true }).waitFor();
    await run.shot("welcome-step4-modes");
    await ui.button("Continue").click();

    // Pick Dark look in Step 5, then close halfway to confirm welcome returns with dark kept.
    await title(/^Good (morning|afternoon|evening)$/).waitFor();
    await page().getByRole("radio", { name: "Dark", exact: true }).click();
    await until(
      async () => (await page().locator("html").getAttribute("data-theme")) === "dark",
      "the window to turn dark",
    );
    await run.shot("welcome-step5-done");
    await run.close();
    await run.start({ env, welcome: true });
    await title("Ask, research and build in one place").waitFor();
    assert.equal(await page().locator("html").getAttribute("data-theme"), "dark");
  });

  await step(
    "sample project opens in one press with live page, finished research, and draft",
    async () => {
      // 1 click from first start to live sample project page!
      await ui.button("Try the sample project").click();
      await page().locator(".sh").waitFor();
      const list = await run.app.invoke("workspace_list");
      const sample = list.find((w) => w.name === "Harbour tides");
      assert.ok(sample, "sample project created");
      assert.equal(sample.trusted, true);

      // Live preview page opened automatically.
      await run.app.page(
        (p) => /^http:\/\/127\.0\.0\.1:\d+\//.test(p.url()),
        "sample preview page",
      );

      // Finished research with real source text blocks and cited notebook page.
      const researches = await run.app.invoke("research_list", { workspaceId: sample.id });
      assert.equal(researches.length, 1);
      assert.equal(researches[0].status, "done");
      assert.equal(researches[0].title, "Wrenmouth Harbour sill rules");
      assert.ok(researches[0].sources >= 2, "sample research has real sources");
      assert.ok(researches[0].highlights >= 1, "sample research has a highlight");
      const notes = await run.app.invoke("note_list", {
        workspaceId: sample.id,
        notebookId: researches[0].notebookId,
      });
      assert.ok(
        notes.some((n) => n.title === "Sill crossing windows" && n.sources.length >= 2),
        "seeded cited notebook page exists",
      );
      await run.shot("sample-opened");

      // Restarting does not show welcome again.
      await run.close();
      await run.start({ env, welcome: true });
      await page().locator(".gr:not(.wl), .sh").first().waitFor();
      assert.equal(await page().locator(".wl").count(), 0);
    },
  );

  await step("Ask button is labelled and one-time article hint dismisses for good", async () => {
    if (await page().locator(".gr").count()) {
      await page()
        .getByRole("button", { name: /^Resume|Internet/ })
        .first()
        .click();
      await page().locator(".sh").waitFor();
    }
    const askBtn = ui.button("Ask Nagi");
    assert.ok((await askBtn.textContent())?.includes("Ask"), "Ask word beside icon");
    assert.ok((await askBtn.getAttribute("title"))?.includes("Ctrl+J"), "shortcut in tooltip");

    await ui.go(docs.guide);
    const hint = page().getByRole("note", { name: "Ask Nagi tip" });
    await hint.waitFor();
    await run.shot("ask-hint");
    await ui.button("Dismiss hint").click();
    await hint.waitFor({ state: "detached" });

    // Never comes back on another real page.
    await ui.go(docs.ferry);
    assert.equal(await hint.count(), 0, "hint stays dismissed permanently");
  });

  await step("brought bookmarks open in folders and Settings replays welcome cleanly", async () => {
    await page().keyboard.press("Control+Shift+O");
    await page().getByRole("heading", { name: "Kitchen", exact: true }).waitFor();
    await page().getByText("Harbour guide", { exact: true }).click();
    await run.app.page((p) => p.url() === docs.guide, "the bookmark to open");

    await page().keyboard.press("Control+,");
    await ui.button("Show it again").click();
    await title("Ask, research and build in one place").waitFor();
    await ui.button("Skip all").click();
    await page().locator(".gr:not(.wl), .sh").first().waitFor();
    noProblems(run);
  });
});
