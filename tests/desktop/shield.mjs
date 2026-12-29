// Ads and trackers are blocked in the real window. Pages and the hosts that look
// like ad servers are served from this computer, so the test needs no internet.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { until } from "./app.mjs";
import { part } from "./part.mjs";

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  return {
    port: server.address().port,
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () => server.close(),
  };
}

part("shield", async ({ run, ui, step }) => {
  const ads = await listen((req, res) => {
    res.writeHead(200, {
      "content-type": req.url?.endsWith(".js") ? "application/javascript" : "text/html",
      "access-control-allow-origin": "*",
    });
    if (req.url?.startsWith("/pagead/")) {
      res.end("window.adLoaded = true;");
      return;
    }
    res.end("<!doctype html><title>ad frame</title><p id='ad'>sponsored</p>");
  });
  const adsOrigin = `http://127.0.0.1:${ads.port}`;
  const site = await listen((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><title>News</title>
<h1>News</h1>
<iframe id="ad-frame" src="${adsOrigin}/frame.html" width="300" height="80"></iframe>
<script src="${adsOrigin}/pagead/ads.js"></script>
<p id="mark">page</p>`);
  });
  const siteOrigin = `http://localhost:${site.port}`;

  try {
    await step("a script and a frame from an ad host are blocked", async () => {
      await run.start({ agent: false });
      await ui.openSample();
      await run.app.invoke("shield_set_custom", {
        text: "||127.0.0.1^\n",
      });
      await ui.go(`${siteOrigin}/`);
      const page = await run.app.page(async (p) => (await p.title()) === "News", "the news page");
      await until(async () => (await page.locator("#mark").count()) === 1, "the page text");
      const loaded = await page.evaluate(() => window.adLoaded === true);
      assert.equal(loaded, false, "the ad script ran");
      const tabs = await run.app.invoke("tab_list", {
        workspaceId: (await run.app.invoke("workspace_list"))[0].id,
      });
      const tab = tabs.find((t) => t.url.startsWith(siteOrigin) || t.url.startsWith(site.origin));
      const status = await run.app.invoke("shield_page", { tabId: tab.id });
      assert.ok(status.blocked >= 1, `nothing was counted as blocked: ${JSON.stringify(status)}`);
    });

    await step("the page itself still loads when blocking is on", async () => {
      const page = await run.app.page(async (p) => (await p.title()) === "News", "the news page");
      assert.equal(await page.locator("h1").innerText(), "News");
    });

    await step("the shield tells who was stopped, also after a restart", async () => {
      const open = async () => {
        await ui.page().getByRole("button", { name: /^Mist/ }).click();
        const sheet = ui.page().getByRole("dialog", { name: "Mist" });
        await sheet.getByText(/ads? (and|or) trackers? stopped (today|in 30 days)/).waitFor();
        return sheet;
      };
      const sheet = await open();
      const row = sheet.getByRole("listitem").filter({ hasText: "127.0.0.1" });
      await row.waitFor();
      await ui.page().waitForTimeout(900); // The mist has risen.
      await run.shot("the report on what was stopped");
      const { stopped, most } = await run.app.invoke("shield_report", {});
      assert.equal(most[0].name, "127.0.0.1");
      assert.ok(!JSON.stringify(most).includes("localhost"), "the page itself was written down");
      await ui.page().keyboard.press("Escape");
      await sheet.waitFor({ state: "detached" });

      await run.close();
      await run.start({ agent: false });
      const after = await run.app.invoke("shield_report", {});
      assert.ok(after.stopped >= stopped, `${after.stopped} of ${stopped} were kept`);
      assert.equal(after.days.length, 30);
      assert.equal(after.days.at(-1).stopped, after.stopped);

      await run.app.invoke("history_delete_range", { since: Date.now() - 60_000 });
      const cleared = await run.app.invoke("shield_report", {});
      assert.ok(cleared.stopped < after.stopped, "clearing history left the counts");
      await ui.openProject((await run.app.invoke("workspace_list"))[0].name);
    });

    await step("a destination covered by a host rule still loads as the main page", async () => {
      const blocked = await listen((_req, res) => {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<!doctype html><title>On the list</title><h1 id='here'>Still here</h1>");
      });
      try {
        await ui.go(`http://127.0.0.1:${blocked.port}/`);
        const page = await run.app.page(
          async (p) => (await p.title()) === "On the list",
          "the listed host",
        );
        await until(async () => (await page.locator("#here").count()) === 1, "the listed page");
        assert.equal(await page.locator("h1").innerText(), "Still here");
      } finally {
        blocked.close();
      }
    });

    await step("turning blocking off for this site lets the ad script run", async () => {
      await ui.go(`${siteOrigin}/`);
      await run.app.invoke("shield_set_site", { origin: siteOrigin, on: false });
      const tabs = await run.app.invoke("tab_list", {
        workspaceId: (await run.app.invoke("workspace_list"))[0].id,
      });
      const tab = tabs.find((t) => t.url.startsWith(siteOrigin) || t.url.startsWith(site.origin));
      await run.app.invoke("browser_navigate", { id: tab.id, url: `${siteOrigin}/?again=1` });
      await until(async () => {
        for (const p of await run.app.pages()) {
          try {
            if (await p.evaluate(() => window.adLoaded === true)) return true;
          } catch {
            /* the page may still be loading */
          }
        }
        return false;
      }, "the ad script");
    });

    await step("turning the shield off survives another privacy save and a restart", async () => {
      await run.app.invoke("shield_set_on", { on: false });
      const settings = await run.app.invoke("settings_load");
      settings.privacy = { ...settings.privacy, historyDays: 30 };
      await run.app.invoke("settings_save", { settings });
      await run.close();
      await run.start({ agent: false });
      const status = await run.app.invoke("shield_status");
      assert.equal(status.on, false, "the shield came back on after a privacy save");
    });
  } finally {
    ads.close();
    site.close();
  }
});
