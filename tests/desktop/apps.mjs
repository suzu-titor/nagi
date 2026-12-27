// The application rail in the real window, against pages served from this computer: an address
// added by hand, its sign-in kept and shared with tabs, sleep and closing, its own window, a
// small window for signing in, and a page that cannot reach Nagi.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { launch, pathWithoutAgents, repo, sleep, until } from "./app.mjs";
import { targets } from "./engine.mjs";

const output = join(process.env.NAGI_TEST_OUTPUT ?? resolve(repo, ".local/desktop"), "apps");
mkdirSync(output, { recursive: true });

/** Seconds a closed panel's page stays awake here. It is closed after three times as long. */
const SLEEP = 3;

const PAGES = {
  "/app": `<!doctype html><title>(2) Local app</title>
<body style="font:16px system-ui;padding:24px">
<h1>Local app</h1>
<p><a href="/elsewhere" target="_blank">Read elsewhere</a></p>
<p><button onclick="open('/sign-in', 'signin', 'width=420,height=520')">Sign in</button></p>
<p><button onclick="play()">Play</button> <button onclick="tone.close()">Stop</button></p>
<p id="ticks">0</p>
<script>
  // A tone far too quiet to hear, which still counts as sound.
  function play() {
    window.tone = new AudioContext();
    const source = tone.createOscillator();
    const volume = tone.createGain();
    volume.gain.value = 0.002;
    source.connect(volume).connect(tone.destination);
    source.start();
  }
  if (!document.cookie.includes("seen=1")) document.cookie = "seen=1; max-age=3600";
  window.born = Math.random();
  let n = 0;
  setInterval(() => (ticks.textContent = ++n), 100);
</script>`,
  "/sign-in": `<!doctype html><title>Signing in</title><p>Signing in</p>
<script>
  setTimeout(() => {
    opener.document.title = "Signed in";
    close();
  }, 1500);
</script>`,
  "/elsewhere": "<!doctype html><title>Elsewhere</title><p>Elsewhere</p>",
  "/tab": "<!doctype html><title>A tab</title><p>A tab</p>",
};

async function serve(t) {
  const server = createServer((request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(PAGES[new URL(request.url, "http://x").pathname] ?? "");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

async function start(data) {
  return launch({
    // The page is muted by hand below. Muted by the engine, it would not count as playing.
    sound: true,
    data,
    output,
    path: pathWithoutAgents(),
    env: { NAGI_APP_SLEEP_SECONDS: String(SLEEP) },
  });
}

/** The saved rail and what the core says of its pages. */
async function state(app) {
  const { apps } = await app.invoke("settings_load");
  const entries = apps.items.map(({ id, title, url, background, notify, muted }) => ({
    ...{ id, title, url, background, notify, muted },
  }));
  return { apps, pages: await app.invoke("apps_sync", { apps: entries }) };
}

const at = (path) => (page) => new URL(page.url()).pathname === path;
const open = async (app, path) => {
  for (const page of await app.pages()) if (at(path)(page)) return page;
};

test("an app has its own page, keeps its sign-in and reaches nothing of Nagi's", {
  timeout: 420_000,
}, async (t) => {
  const origin = await serve(t);
  const data = mkdtempSync(join(tmpdir(), "nagi-desktop-apps-"));
  let app = await start(data);
  t.after(async () => {
    await app.kill().catch(() => {});
    rmSync(data, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
  });
  let { ui } = app;
  const mark = () => ui.locator(".ap-app").first();
  const panel = () => ui.locator(".ap-panel");

  await t.test("the rail appears with its list, and takes any address", async () => {
    await ui.getByRole("button", { name: "Try a sample project" }).click();
    await ui.waitForSelector(".sh-toolbar");
    await ui.getByRole("button", { name: "Add an app" }).click();
    await ui.getByRole("textbox", { name: "Web address" }).fill(`${origin}/app`);
    await ui.getByRole("textbox", { name: "Web address" }).press("Enter");
    await panel().getByRole("heading", { name: "127.0.0.1" }).waitFor();
    await app.page(at("/app"), "the app's page");
    await until(
      async () => (await mark().getAttribute("aria-label")) === "127.0.0.1",
      "no dot while the app is being looked at",
    );
    await sleep(800);
    await app.screenshot(join(output, "panel.png"));
  });

  await t.test("its page cannot call Nagi", async () => {
    const page = await app.page(at("/app"), "the app's page");
    const answer = await page.evaluate(async () => {
      const internals = window.__TAURI_INTERNALS__;
      if (!internals) return "no bridge";
      try {
        // On Nagi's own Chromium nobody even hears the question.
        const silent = new Promise((done) => setTimeout(done, 5_000, "no answer"));
        const asked = internals.invoke("settings_load").then(() => "answered");
        return await Promise.race([asked, silent]);
      } catch (error) {
        return `refused: ${JSON.stringify(error)}`;
      }
    });
    assert.notEqual(answer, "answered");
    assert.ok(!app.errors.length, app.errors.join("\n"));
  });

  await t.test("its own window takes the running page and gives it back", async () => {
    const born = await (await app.page(at("/app"), "the app's page")).evaluate(() => window.born);
    await panel().getByRole("button", { name: "Open in its own window" }).click();
    await until(async () => (await state(app)).pages[0]?.popped, "its own window");
    assert.equal(await panel().count(), 0);
    assert.equal(
      await (await app.page(at("/app"), "the moved page")).evaluate(() => window.born),
      born,
    );
    const id = (await state(app)).apps.items[0].id;
    await app.invoke("apps_pop_in", { id });
    await until(async () => !(await state(app)).pages[0]?.popped, "the page to come back");
    await mark().click();
    await panel().waitFor();
    assert.equal(
      await (await app.page(at("/app"), "the page again")).evaluate(() => window.born),
      born,
    );
  });

  await t.test("moving back and forth many times never freezes Nagi", async () => {
    const id = (await state(app)).apps.items[0].id;
    const answered = (what, command) =>
      Promise.race([
        app.invoke(command, { id }),
        sleep(15_000).then(() => assert.fail(`Nagi froze while the app moved ${what}`)),
      ]);
    for (let i = 0; i < 25; i++) {
      await answered("out", "apps_pop_out");
      // Each time a little later, so that the change of focus falls in every part of the way back.
      await sleep((i * 7) % 60);
      await answered("back", "apps_pop_in");
    }
    // As the other steps expect it.
    await until(async () => !(await state(app)).pages[0]?.popped, "the page to be back");
    if (!(await panel().count())) await mark().click();
    await panel().waitFor();
  });

  await t.test("signing in gets a small window that can answer the page", async () => {
    const page = await app.page(at("/app"), "the app's page");
    const all = () => targets(join(data, "pages"));
    const signIn = async () => (await all()).find((p) => p.url.endsWith("/sign-in"));
    const button = page.getByRole("button", { name: "Sign in" });
    await button.evaluate((it) => void setTimeout(() => it.click(), 1_500));
    await app.unwatched(async () => {
      await until(signIn, "the sign-in window");
      const answered = async () => (await all()).some((p) => p.title === "Signed in");
      await until(answered, "the answer from the window");
      await until(async () => !(await signIn()), "the window to close itself");
    });
    ui = app.ui;
  });

  await t.test("a link to another page opens a tab, which shares the sign-in", async () => {
    const page = await app.page(at("/app"), "the app's page");
    await page.getByRole("link", { name: "Read elsewhere" }).click();
    const tab = await app.page(at("/elsewhere"), "the link in a tab");
    await ui
      .getByRole("button", { name: /Elsewhere/ })
      .first()
      .waitFor();
    assert.match(await tab.evaluate(() => document.cookie), /seen=1/);
  });

  await t.test(
    "a closed panel's page sleeps, then closes, and comes back where it was",
    async () => {
      if (!(await panel().count())) await mark().click();
      await panel().getByRole("button", { name: "Close panel" }).click();
      const first = (await state(app)).pages[0];
      assert.equal(first.live, true);
      await until(async () => (await state(app)).pages[0].asleep, "the page to sleep", 20_000);
      await until(async () => !(await state(app)).pages[0].live, "the page to close", 30_000);
      await until(async () => !(await open(app, "/app")), "its page to have gone");
      await mark().click();
      await app.page(at("/app"), "the page again");
    },
  );

  await t.test("while it plays sound it stays awake, and sleeps once it is quiet", async () => {
    if (!(await panel().count())) await mark().click();
    // Muted first, so that nothing is heard. A muted page still counts as playing.
    await mark().click({ button: "right" });
    await ui.getByRole("menuitemradio", { name: "Mute sound" }).click();
    const page = await app.page(at("/app"), "the app's page");
    await page.getByRole("button", { name: "Play" }).click();
    await panel().getByRole("button", { name: "Turn sound on" }).waitFor();
    await until(async () => (await state(app)).pages[0].audible, "the sound to be noticed");
    await panel().getByRole("button", { name: "Close panel" }).click();
    await sleep(SLEEP * 3000 + 2000);
    const [playing] = (await state(app)).pages;
    assert.equal(playing.live, true);
    assert.equal(playing.asleep, false);
    // The page is off screen, where nothing can be clicked.
    await page.evaluate(() => window.tone.close());
    // It sleeps before it closes: the time counts from the silence, not from the closed panel.
    await until(async () => (await state(app)).pages[0].asleep, "the quiet page to sleep", 20_000);
    assert.equal((await state(app)).pages[0].live, true);
  });

  await t.test("kept running, it stays awake after its panel closes", async () => {
    // Its page slept or closed above, and opening it wakes it.
    await mark().click();
    await mark().click({ button: "right" });
    await ui.getByRole("menuitemradio", { name: "Keep running when closed" }).click();
    if (await panel().count()) {
      await panel().getByRole("button", { name: "Close panel" }).click();
    }
    await sleep(SLEEP * 3000 + 2000);
    const [running] = (await state(app)).pages;
    assert.equal(running.live, true);
    assert.equal(running.asleep, false);
  });

  await t.test("after a restart the rail, its app and the sign-in are still there", async () => {
    await app.close();
    app = await start(data);
    ui = app.ui;
    const { apps } = await state(app);
    assert.equal(apps.shown, true);
    assert.equal(apps.items.length, 1);
    assert.equal(apps.items[0].background, true);
    // Kept running, so it starts with Nagi.
    const page = await app.page(at("/app"), "the app's page, started by itself");
    assert.match(await page.evaluate(() => document.cookie), /seen=1/);
    if (!(await ui.locator(".sh").count())) {
      await ui
        .getByRole("button", { name: /harbour|sample|Tide/i })
        .first()
        .click();
    }
    await mark().click();
    await panel().waitFor();
    await sleep(800);
    await app.screenshot(join(output, "after-restart.png"));
  });
});
