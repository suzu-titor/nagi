// What goes wrong around the assistant: no network, no agent installed, refused
// addresses and a damaged database. Failed runs are in restart.mjs.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { sleep, until } from "./app.mjs";
import { site, steps, suite } from "./suite.mjs";
import { screen } from "./ui.mjs";

test("failure paths", { timeout: 420_000 }, async (t) => {
  const run = suite("failures");
  const docs = await site();
  t.after(async () => {
    docs.close();
    await run.cleanup();
  });
  const step = steps(t, run);
  let mode = "";
  const scenario = async (name, work) => {
    let passed = false;
    await step(name, async () => {
      await work();
      passed = true;
    });
    // The next scenario starts from a fresh app rather than a confused one.
    if (!passed && run.app) await run.kill().catch(() => {});
  };

  const ui = () => run.app.ui;
  const button = (name) => ui().getByRole("button", { name, exact: true });
  const view = screen(run);
  /** The app, with the sample project open. Restarted only when needed. */
  const inProject = async ({ agent = true } = {}) => {
    const wanted = String(agent);
    if (!run.app || mode !== wanted) {
      await run.start({ agent });
      mode = wanted;
    }
    if (await ui().locator(".gr").isVisible()) {
      const [project] = await run.app.invoke("workspace_list");
      const last = project?.name === "Internet" ? "Go on browsing" : `Resume ${project?.name}`;
      if (project) await button(last).click();
      else await run.app.openSample();
      await ui().waitForSelector(".sh");
    }
    return (await run.app.invoke("workspace_list"))[0];
  };
  await scenario("starts offline and opens a project", async () => {
    const project = await inProject({ agent: false });
    assert.equal(project.name, "Harbour tides");
  });

  await scenario("an unreachable site says so, and the tab recovers", async () => {
    await inProject({ agent: false });
    // A real, reserved site: it fails only because these tests are offline.
    await ui().locator("#nagi-address").fill("https://example.com/");
    await ui().keyboard.press("Enter");
    const alert = ui().locator(".browser-pane [role=alert]");
    await alert.waitFor({ timeout: 30_000 });
    assert.ok((await alert.innerText()).length > 10);
    await run.shot("unreachable");
    await ui().locator("#nagi-address").fill(docs.guide);
    await ui().keyboard.press("Enter");
    await run.app.page((p) => p.url() === docs.guide, "the local page");
    await alert.waitFor({ state: "detached" });
  });

  await scenario("leaving a page that is still loading does not spoil the next", async () => {
    await inProject({ agent: false });
    // Its picture never comes, so it is never done.
    const slow = createServer((req, res) => {
      if (req.url === "/never.png") return;
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<!doctype html><title>Slow</title><h1>Slow</h1><img src='/never.png'>");
    });
    await new Promise((done) => slow.listen(0, "127.0.0.1", done));
    slow.unref();
    try {
      const alert = ui().locator(".browser-pane [role=alert]");
      for (let n = 0; n < 4; n += 1) {
        const at = `http://127.0.0.1:${slow.address().port}/${n}`;
        await ui().locator("#nagi-address").fill(at);
        await ui().keyboard.press("Enter");
        await run.app.page((p) => p.url() === at, "the slow page");
        await sleep(400);
        assert.equal(await alert.count(), 0, "the slow page was called broken");
      }
      await ui().locator("#nagi-address").fill(docs.guide);
      await ui().keyboard.press("Enter");
      await run.app.page((p) => p.url() === docs.guide, "the next page");
      await sleep(1000);
      assert.equal(await alert.count(), 0, "the next page was called broken");
    } finally {
      slow.closeAllConnections();
      slow.close();
    }
  });

  await scenario(
    "a download, an empty answer or a stopped load leaves the page as it was",
    async () => {
      await inProject({ agent: false });
      const asked = [];
      const site = createServer((req, res) => {
        asked.push(req.url);
        if (req.url === "/never") return;
        if (req.url === "/empty") return res.writeHead(204).end();
        if (req.url === "/tides.csv") {
          const file = { "content-type": "text/csv", "content-disposition": "attachment" };
          return res.writeHead(200, file).end("high,low\n");
        }
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<!doctype html><title>Links</title><h1>Links</h1>");
      });
      await new Promise((done) => site.listen(0, "127.0.0.1", done));
      site.unref();
      try {
        const at = `http://127.0.0.1:${site.address().port}`;
        const alert = ui().locator(".browser-pane [role=alert]");
        await ui().locator("#nagi-address").fill(`${at}/`);
        await ui().keyboard.press("Enter");
        const page = await run.app.page((p) => p.url() === `${at}/`, "the page of links");
        for (const path of ["/tides.csv", "/empty", "/never"]) {
          await page.evaluate((to) => location.assign(to), path).catch(() => {});
          await until(() => asked.includes(path), `${path} to be asked for`);
          if (path === "/never") await ui().getByRole("button", { name: "Stop loading" }).click();
          await sleep(900);
          assert.equal(await alert.count(), 0, `${path} was called broken`);
          assert.equal(await page.locator("h1").innerText(), "Links", `${path} took the page away`);
        }
        await ui().getByRole("button", { name: "Reload" }).waitFor();
      } finally {
        site.closeAllConnections();
        site.close();
      }
    },
  );

  await scenario("a site that asks for a password is not called broken", async () => {
    await inProject({ agent: false });
    const alert = ui().locator(".browser-pane [role=alert]");
    await ui().locator("#nagi-address").fill(docs.locked);
    await ui().keyboard.press("Enter");
    await until(() => docs.asked.includes("/locked"), "the site to be asked");
    await sleep(1500);
    assert.equal(await alert.count(), 0, await alert.allInnerTexts().then(String));
    // Leaving the page takes its password prompt away.
    await ui().locator("#nagi-address").fill(docs.guide);
    await ui().keyboard.press("Enter");
    await run.app.page((p) => p.url() === docs.guide, "the local page");
  });

  await scenario("a page keeps its place when its tab or Nagi closes", async () => {
    await inProject({ agent: false });
    const shown = (url) => run.app.page((p) => p.url() === url, "the page");
    const place = (url, y) =>
      until(
        async () => (await (await shown(url)).evaluate(() => scrollY)) === y,
        `the page at ${y}`,
      );
    const scrollTo = async (url, y) => {
      await until(async () => {
        const page = await shown(url);
        await page.evaluate((to) => window.scrollTo(0, to), y);
        return page.evaluate((to) => document.readyState === "complete" && scrollY === to, y);
      }, "the page to scroll");
      // The page says where it is a moment after it came to rest. Nobody closes it sooner.
      await sleep(400);
    };
    const reopen = async (url) => {
      await ui().locator("#nagi-address").focus();
      await ui().keyboard.press("Control+w");
      await until(async () => (await run.app.pages()).every((p) => p.url() !== url), "closed");
      await ui().keyboard.press("Control+Shift+t");
    };
    const go = async (url) => {
      await ui().locator("#nagi-address").fill(url);
      await ui().keyboard.press("Enter");
      await shown(url);
    };
    await go(docs.ferry);
    await go(docs.guide);
    // Several times over, since a new page's empty start may or may not be heard.
    for (const y of [900, 300, 1200, 700]) {
      await scrollTo(docs.guide, y);
      await reopen(docs.guide);
      await place(docs.guide, y);
    }
    // The address that is already open, entered again, is a reload.
    const asked = docs.asked.length;
    await go(docs.guide);
    await until(() => docs.asked.length > asked, "the page to be asked for again");
    await sleep(500);
    await place(docs.guide, 700);
    await go(docs.growing);
    await scrollTo(docs.growing, 1100);
    await reopen(docs.growing);
    await place(docs.growing, 1100);
    await scrollTo(docs.growing, 1500);
    assert.equal(await run.close(), 0);
    await inProject({ agent: false });
    await place(docs.growing, 1500);
  });

  await scenario("a crash of Nagi's own window brings the project back", async () => {
    await inProject({ agent: false });
    await ui().locator("#nagi-address").fill(docs.guide);
    await ui().keyboard.press("Enter");
    const page = await run.app.page((p) => p.url() === docs.guide, "the page");
    await page.evaluate(() => {
      window.stillHere = true;
    });
    await run.app.crashInterface();
    await ui().waitForSelector(".sh", { timeout: 30_000 });
    await ui().locator(".ui-toast").filter({ hasText: "loaded again" }).waitFor();
    const same = await run.app.page((p) => p.url() === docs.guide, "the page");
    assert.equal(await same.evaluate(() => window.stillHere), true, "the page itself carried on");
    await until(async () => (await same.evaluate(() => innerWidth)) > 200, "the page on screen");
    await run.shot("after the window crashed");
    // It answers as before.
    await ui().locator("#nagi-address").fill(docs.ferry);
    await ui().keyboard.press("Enter");
    await run.app.page((p) => p.url() === docs.ferry, "the next page");
  });

  await scenario("a link clicked in another program opens when Nagi starts with it", async () => {
    await run.start({ agent: false, args: [docs.guide, "file:///C:/private.txt"] });
    mode = "";
    await run.app.page((p) => p.url() === docs.guide, "the page of the link");
    await until(async () => /127\.0\.0\.1/.test(await view.address().inputValue()), "its address");
    const urls = (await run.app.pages()).map((p) => p.url());
    assert.ok(!urls.some((url) => url.startsWith("file:")), urls.join(", "));
    await run.shot("started with a link");
  });

  await scenario("a file address is refused", async () => {
    await inProject({ agent: false });
    const file = join(run.root, "private.txt");
    writeFileSync(file, "Synthetic private text.");
    await ui().locator("#nagi-address").fill(pathToFileURL(file).href);
    await ui().keyboard.press("Enter");
    await ui().locator(".ui-toast").filter({ hasText: "http or https" }).waitFor();
    await sleep(500);
    const urls = (await run.app.pages()).map((p) => p.url());
    assert.ok(!urls.some((url) => url.startsWith("file:")), urls.join(", "));
  });

  await scenario("with no agent installed, Send is off and typing still works", async () => {
    await inProject({ agent: false });
    await view.showConversation();
    await view.composer().getByText("No provider is ready.").waitFor();
    await view.box().fill("Keep this text");
    assert.ok(await view.send().isDisabled());
    await run.shot("no agent");
  });

  await scenario("a damaged database is set aside and the app still opens", async () => {
    await inProject();
    await run.close();
    writeFileSync(join(run.data, "nagi.db"), "not a database");
    for (const file of ["nagi.db-wal", "nagi.db-shm"]) {
      rmSync(join(run.data, file), { force: true });
    }
    await run.start();
    mode = "";
    await ui().locator(".gr").waitFor();
    await ui().locator(".ui-toast").waitFor();
    await run.shot("damaged database");
    // The running program keeps the lock to itself.
    const busy = ["nagi.db", "users.lock", "chromium.lock"];
    const kept = readdirSync(run.data, { withFileTypes: true })
      .filter((entry) => entry.isFile() && !busy.includes(entry.name))
      .filter((entry) => readFileSync(join(run.data, entry.name)).includes("not a database"));
    assert.equal(kept.length, 1, "the damaged file is kept");
  });
});
