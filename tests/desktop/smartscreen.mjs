// Microsoft SmartScreen settings (off by default), process arguments, shared pages
// environment across tabs and side-rail apps, HTTP 4xx/5xx non-warning handling, and
// window.close() protection. Runs completely offline against local pages.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { powershell, sleep, until } from "./app.mjs";
import { CHROMIUM } from "./engine.mjs";
import { part } from "./part.mjs";

/** Main browser processes of this run's WebView2 environments, told apart by data folder. */
async function browserLines(data) {
  const filter = `"Name='msedgewebview2.exe'"`;
  const script = `ConvertTo-Json -Compress @(Get-CimInstance Win32_Process -Filter ${filter} |
    Where-Object { $_.CommandLine -like '*${data}*' -and $_.CommandLine -notlike '*--type=*' } |
    ForEach-Object { $_.CommandLine })`;
  const parsed = JSON.parse((await powershell(["-Command", script])) || "[]");
  if (!parsed) return [];
  return Array.isArray(parsed) ? parsed : [parsed];
}

const byFolder = (lines, sub) =>
  lines.find((line) => line.toLowerCase().includes(`\\${sub}\\ebwebview`));

/** Local server returning HTTP 200/403/404/500, empty 404/500, and a window.close() test page. */
async function statusSite() {
  const server = createServer((req, res) => {
    if (req.url === "/close-test") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(
        `<!doctype html><title>Close test</title><h1>Close test</h1>
<button id="close-btn" onclick="window.close()">Close</button>
<script>window.close();</script>`,
      );
    }
    const code = Number(req.url?.slice(1, 4)) || 200;
    res.writeHead(code, { "content-type": "text/html; charset=utf-8" });
    if (req.url?.includes("empty")) return res.end();
    res.end(`<!doctype html><title>Status ${code}</title><h1>Status ${code}</h1>`);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    at: (path) => `${base}/${path}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

part("smartscreen", async ({ run, docs, ui, step }) => {
  const local = await statusSite();
  const page = () => ui.page();
  const load = () => run.app.invoke("settings_load");
  const startup = () => run.app.invoke("app_startup");
  const openPrivacy = async () => {
    await page().keyboard.press("Control+,");
    const sheet = page().getByRole("dialog", { name: "Settings" });
    await sheet.waitFor();
    await sheet
      .getByRole("navigation", { name: "Settings categories" })
      .getByRole("button", { name: "Privacy" })
      .click();
    return sheet;
  };
  // Chromium has no SmartScreen. Its privacy switch controls third-party cookies in
  // the profile shared by pages and apps. Read back the engine's own setting.
  const cookies = async (blocked) => {
    const level = blocked ? "strict" : "off";
    await until(async () => (await run.app.invoke("privacy_tracking_get")) === level, level);
    assert.equal((await startup()).smartScreenActive, false);
    assert.deepEqual(await browserLines(run.data), [], "no WebView2 process for this profile");
  };
  const changeCookies = async (blocked) => {
    const sheet = await openPrivacy();
    const toggle = sheet.getByRole("switch", { name: "Block cookies from other sites" });
    await toggle.waitFor();
    assert.equal(
      await sheet.getByRole("switch", { name: /Warn about dangerous sites/ }).count(),
      0,
    );
    assert.equal(await toggle.getAttribute("aria-checked"), String(!blocked));
    await toggle.click();
    await until(
      async () => (await load()).privacy.tracking === (blocked ? "strict" : "balanced"),
      "cookie preference saved",
    );
    await cookies(blocked);
    await ui.closeSettings();
  };
  let project;

  try {
    await step("starts with SmartScreen off by default for both interface and pages", async () => {
      await run.start({ agent: false });
      assert.equal((await startup()).smartScreenActive, false);
      project = await ui.openSample();
      await ui.go(docs.guide);

      if (CHROMIUM) return cookies(false);
      const lines = await browserLines(run.data);
      const uiLine = byFolder(lines, "ui");
      const pagesLine = byFolder(lines, "pages");
      assert.ok(uiLine, "found the interface WebView2 process");
      assert.ok(pagesLine, "found the pages WebView2 process");
      assert.match(uiLine, /msSmartScreenProtection/, "interface keeps SmartScreen off");
      assert.match(pagesLine, /msSmartScreenProtection/, "pages keep SmartScreen off by default");
    });

    await step(
      CHROMIUM
        ? "blocking third-party cookies applies to pages and apps after restart"
        : "turning dangerous site warnings on asks for a restart and enables SmartScreen for pages and apps",
      async () => {
        if (CHROMIUM) await changeCookies(true);
        else {
          const sheet = await openPrivacy();
          const toggle = sheet.getByRole("switch", {
            name: "Warn about dangerous sites and downloads",
          });
          await toggle.waitFor();
          assert.equal(await toggle.getAttribute("aria-checked"), "false");
          assert.equal(await sheet.getByRole("button", { name: "Restart now" }).count(), 0);

          await toggle.click();
          assert.equal(await toggle.getAttribute("aria-checked"), "true");
          await sheet.getByRole("button", { name: "Restart now" }).waitFor();
          await until(async () => (await load()).privacy?.smartScreen === true, "setting saved on");
          await run.shot("privacy-on-restart");
        }

        await run.close();
        await run.start({ agent: false });
        assert.equal((await startup()).smartScreenActive, !CHROMIUM);
        if (
          await page()
            .locator(".gr")
            .isVisible()
            .catch(() => false)
        ) {
          await ui.openProject(project.name);
        }
        await ui.go(docs.guide);

        // An app in the side rail shares data/pages with tabs; both must open without 0x8007139F.
        await ui.button("Add an app").click();
        await page().getByRole("textbox", { name: "Web address" }).fill(docs.ferry);
        await page().getByRole("textbox", { name: "Web address" }).press("Enter");
        await run.app.page((p) => p.url() === docs.ferry, "the side-rail app page");

        if (CHROMIUM) return cookies(true);
        const lines = await browserLines(run.data);
        const uiLine = byFolder(lines, "ui");
        const pagesLine = byFolder(lines, "pages");
        assert.ok(uiLine, "found the interface WebView2 process after restart");
        assert.ok(pagesLine, "found the pages WebView2 process after restart");
        assert.match(uiLine, /msSmartScreenProtection/, "interface still keeps SmartScreen off");
        assert.doesNotMatch(
          pagesLine,
          /msSmartScreenProtection/,
          "pages and apps enable SmartScreen after turning the setting on",
        );
      },
    );

    await step(
      "ordinary HTTP 404, 403, 500 and empty 404/500 pages are never marked Unsafe, and window.close() cannot close a navigated tab",
      async () => {
        const tabs = () => run.app.invoke("tab_list", { workspaceId: project.id });
        const visit = async (path) => {
          const url = local.at(path);
          await ui.address().click();
          await ui.address().fill(url);
          await page().keyboard.press("Enter");
          await sleep(1200);
          return url;
        };

        for (const path of ["200", "404", "403", "500", "404empty", "500empty"]) {
          await visit(path);
          assert.equal(
            await page().locator(".sh-warning").count(),
            0,
            `${path} must not show Unsafe`,
          );
          assert.equal(
            await page().locator(".browser-pane [role=alert]").count(),
            0,
            `${path} must not show Nagi error card`,
          );
          assert.ok(
            (await page()
              .getByRole("button", { name: /Bookmark|Bookmarked/i })
              .count()) > 0,
            `${path} keeps the bookmark button`,
          );
          if (!path.includes("empty")) {
            const active = (await tabs()).find((t) => t.url === local.at(path));
            assert.ok(active, `tab url updated to ${path}`);
            const read = await run.app.invoke("browser_read", {
              workspaceId: project.id,
              id: active.id,
              scope: "page",
            });
            assert.ok(
              read?.blocks?.some((b) => b.text.includes(`Status ${path}`)),
              `${path} page remains readable`,
            );
          }
        }

        // An ordinary navigated page calling window.close() (on load or click) cannot close its tab.
        const countBefore = (await tabs()).length;
        const closeUrl = local.at("close-test");
        await ui.go(closeUrl);
        const closePage = await run.app.page((p) => p.url() === closeUrl, "close-test page");
        await closePage.locator("#close-btn").click();
        await sleep(800);
        assert.equal((await tabs()).length, countBefore, "window.close() did not close the tab");
        // Brought back by a restart it is the first page of its tab, and may close itself then.
        await ui.go(docs.guide);
      },
    );

    await step(
      CHROMIUM
        ? "allowing third-party cookies again lasts through a restart"
        : "turning dangerous site warnings back off disables SmartScreen again after restart",
      async () => {
        if (CHROMIUM) await changeCookies(false);
        else {
          const sheet = await openPrivacy();
          const toggle = sheet.getByRole("switch", {
            name: "Warn about dangerous sites and downloads",
          });
          await toggle.waitFor();
          assert.equal(await toggle.getAttribute("aria-checked"), "true");

          await toggle.click();
          assert.equal(await toggle.getAttribute("aria-checked"), "false");
          await sheet.getByRole("button", { name: "Restart now" }).waitFor();
          await until(
            async () => (await load()).privacy?.smartScreen === false,
            "setting saved off",
          );
        }
        await run.close();
        await run.start({ agent: false });
        assert.equal((await startup()).smartScreenActive, false);
        if (
          await page()
            .locator(".gr")
            .isVisible()
            .catch(() => false)
        ) {
          await ui.openProject(project.name);
        }
        await ui.go(docs.guide);

        if (CHROMIUM) return cookies(false);
        const lines = await browserLines(run.data);
        const pagesLine = byFolder(lines, "pages");
        assert.ok(pagesLine, "found the pages WebView2 process after second restart");
        assert.match(
          pagesLine,
          /msSmartScreenProtection/,
          "pages disable SmartScreen again after turning the setting back off",
        );
      },
    );
  } finally {
    local.close();
  }
});
