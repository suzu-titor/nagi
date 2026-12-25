// Ads and trackers are blocked in the real window. Pages and the hosts that look
// like ad servers are served from this computer, so the test needs no internet.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { part } from "./part.mjs";
import { until } from "./app.mjs";

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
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
  const site = await listen((req, res) => {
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
      await ui.go(siteOrigin + "/");
      const page = await run.app.page(
        async (p) => (await p.title()) === "News",
        "the news page",
      );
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

    await step("turning blocking off for this site lets the ad script run", async () => {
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
  } finally {
    ads.close();
    site.close();
  }
});
