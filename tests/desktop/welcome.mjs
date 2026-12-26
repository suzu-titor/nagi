// A first start: the welcome, what it brings over from other browsers, and what it leaves set.
// The other browsers are made up, in folders the app takes for this person's own.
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

  await step("a first start opens with it", async () => {
    env = madeUpBrowsers(run.root, docs);
    await run.start({ env, welcome: true });
    await title("Welcome to Nagi").waitFor();
    await run.shot("welcome");
    await ui.button("Begin").click();
    await title("Bring your things over").waitFor();
  });

  await step("the other browsers are found, and bring what was picked", async () => {
    assert.equal(await box(/Chrome/).isChecked(), true, "the one with the most in it");
    assert.equal(await box(/Firefox/).isChecked(), false);
    await page().getByText("3 bookmarks").waitFor();
    await box(/Firefox/).check();
    await run.shot("browsers");
    await ui.button("Bring them over").click();
    await page()
      .getByText("4 bookmarks and 1 page of history are in Nagi now.", { exact: false })
      .waitFor();
    const marks = await run.app.invoke("bookmark_list", { workspaceId: null });
    const folder = (title) => marks.find((m) => m.title === title)?.folder;
    assert.deepEqual(folder("Lemon tart"), ["Kitchen"]);
    assert.deepEqual(folder("Fox tracks"), ["Firefox"]);
    assert.equal(folder("A script"), undefined, "an address that is no web page");
    const history = await run.app.invoke("history_list", {});
    assert.deepEqual(
      history.entries.map((e) => e.title),
      ["Sourdough, slowly"],
      "only as far back as Nagi keeps its own",
    );
    await ui.button("Continue").click();
  });

  await step("a choice for passwords is kept, and Nagi's own needs nothing", async () => {
    await title("Where do your passwords live?").waitFor();
    await page().getByRole("radio", { name: /^Nagi/ }).check();
    await until(
      async () => (await run.app.invoke("settings_load")).privacy?.passwords === "nagi",
      "the choice to be saved",
    );
    await run.shot("passwords");
    await ui.button("Continue").click();
  });

  await step("closed halfway, it is there again", async () => {
    await title("Pick a look you like").waitFor();
    await page().getByRole("radio", { name: "Dark", exact: true }).click();
    await until(
      async () => (await page().locator("html").getAttribute("data-theme")) === "dark",
      "the window to turn dark",
    );
    await run.shot("look");
    await run.close();
    await run.start({ env, welcome: true });
    await title("Welcome to Nagi").waitFor();
    assert.equal(await page().locator("html").getAttribute("data-theme"), "dark");
  });

  await step("it ends in the browser and does not come back", async () => {
    await ui.button("Begin").click();
    await title("Bring your things over").waitFor();
    await ui.button("Not now").click();
    await ui.button("Continue").click();
    await title("Pick a look you like").waitFor();
    await ui.button("Continue").click();
    await title("A few last things").waitFor();
    await run.shot("last things");
    await ui.button("Continue").click();
    await title(/^Good (morning|afternoon|evening)$/).waitFor();
    await run.shot("done");
    await ui.button("Start browsing").click();
    await page().locator(".sh").waitFor();
    await run.close();
    await run.start({ env, welcome: true });
    await page().locator(".gr:not(.wl), .sh").first().waitFor();
    assert.equal(await page().locator(".wl").count(), 0);
  });

  await step("what came over is there to open, in folders", async () => {
    await ui.button("Browse without a project").click();
    await page().locator(".sh").waitFor();
    await page().keyboard.press("Control+Shift+O");
    await page().getByRole("heading", { name: "Kitchen", exact: true }).waitFor();
    await run.shot("bookmarks");
    await page().getByText("Harbour guide", { exact: true }).click();
    await run.app.page((p) => p.url() === docs.guide, "the bookmark to open");
  });

  await step("Settings shows the welcome again, and skipping it comes back", async () => {
    await page().keyboard.press("Control+,");
    await ui.button("Show it again").click();
    await title("Welcome to Nagi").waitFor();
    await ui.button("Skip setup").click();
    await ui.button("Browse without a project").waitFor();
    noProblems(run);
  });
});
