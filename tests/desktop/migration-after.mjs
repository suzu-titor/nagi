// Runs on the upgraded Chromium Nagi after update-after.mjs.
// Proves cookies, localStorage, IndexedDB, zoom, site permissions, UI localStorage, and password
// manager extension state carried over while keeping original WebView2 files untouched.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { sleep, until } from "./app.mjs";
import { connect } from "./engine.mjs";
import { part } from "./part.mjs";

const PORT = 41937;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const KEEPER_ID = "aeblfdkhhhdcdjpifhhbdiojplfjncoa";

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

async function startCheckServer() {
  const seenHeaders = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, ORIGIN);
    if (url.pathname === "/check") {
      seenHeaders.push(req.headers.cookie ?? "");
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(`<!doctype html><title>checking</title><script>
        (async () => {
          const ls = localStorage.getItem("nagi_mig_ls");
          const idb = await new Promise((resolve) => {
            const req = indexedDB.open("nagi_mig_idb", 1);
            req.onupgradeneeded = () => req.result.createObjectStore("kv");
            req.onsuccess = () => {
              const tx = req.result.transaction("kv", "readonly");
              const get = tx.objectStore("kv").get("k");
              get.onsuccess = () => { req.result.close(); resolve(get.result ?? null); };
              get.onerror = () => { req.result.close(); resolve(null); };
            };
            req.onerror = () => resolve(null);
          });
          window.__MIG = { cookie: document.cookie, ls, idb };
          document.title = "check-done";
        })();
      </script>`);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(PORT, "127.0.0.1", resolve));
  return { server, seenHeaders };
}

part("migration-after", async ({ run, ui, step }) => {
  const { server, seenHeaders } = await startCheckServer();
  let pagesConn;

  try {
    await step("migration report is present and original WebView2 files are untouched", async () => {
      const markerPath = join(run.data, "chromium", ".webview2-migration.json");
      assert.ok(existsSync(markerPath), "migration report written");
      const report = JSON.parse(readFileSync(markerPath, "utf8"));
      console.log("MIGRATION_REPORT", JSON.stringify(report));
      assert.ok(
        report.status === "migrated" || report.status === "partial",
        `unexpected migration status: ${report.status}`,
      );

      const savedPath = process.env.NAGI_MIGRATION_STATE;
      if (savedPath && existsSync(savedPath)) {
        const { hashes } = JSON.parse(readFileSync(savedPath, "utf8"));
        const eb = join(run.data, "pages", "EBWebView");
        for (const [rel, expected] of Object.entries(hashes)) {
          const full = join(eb, rel);
          assert.ok(existsSync(full), `original WebView2 file missing: ${rel}`);
          assert.equal(sha256(full), expected, `original WebView2 file modified: ${rel}`);
        }
      }
    });

    await step("cookies, localStorage, IndexedDB, zoom, permissions, UI state, and extension survived", async () => {
      await run.start({ agent: false });
      const projects = await run.app.invoke("workspace_list");
      const [project] = projects;

      // UI localStorage on tauri.localhost carried over.
      const uiView = await run.app.ui.evaluate(() => localStorage.getItem("nagi.notebooks.view"));
      assert.equal(uiView, "map", "UI localStorage survived migration");

      // Site permissions carried over (popups from nagi.db, notifications from WebView2 Preferences).
      const perms = await run.app.invoke("permissions_list");
      console.log("MIGRATED_PERMS", JSON.stringify(perms));
      assert.ok(
        perms.some((p) => p.origin === ORIGIN && p.kind === "popups" && p.state === "allow"),
        "popup permission survived",
      );
      assert.ok(
        perms.some((p) => p.origin === ORIGIN && p.kind === "notifications" && p.state === "allow"),
        "WebView2 notification permission survived",
      );

      await ui.openProject(project.name);
      const page = await ui.newTab(`${ORIGIN}/check`);
      await until(async () => (await page.title()) === "check-done", "check page evaluated", 20_000);
      const got = await page.evaluate(() => window.__MIG);
      console.log("MIGRATION_WEB_CHECK", JSON.stringify({ hasHeader: seenHeaders.some((h) => h.includes("nagi_mig=")), ls: got.ls, idb: got.idb }));

      assert.ok(
        seenHeaders.some((h) => h.includes("nagi_mig=harbour-cookie")),
        "cookie sent in HTTP Cookie header after migration",
      );
      assert.ok(got.cookie.includes("nagi_mig=harbour-cookie"), "cookie readable from document.cookie");
      assert.equal(got.ls, "harbour-ls", "localStorage survived migration");
      assert.equal(got.idb, "harbour-idb", "IndexedDB survived migration");

      // Per-site zoom stayed 1.25x (stepping in once goes from 1.25 -> 1.5).
      const tabs = await run.app.invoke("tab_list", { workspaceId: project.id });
      const checkTab = tabs.find((t) => t.url.startsWith(ORIGIN));
      assert.ok(checkTab, "check tab found in tab_list");
      const nextZoom = await run.app.invoke("browser_zoom", { id: checkTab.id, step: "in" });
      assert.equal(nextZoom, 1.5, "per-site zoom stayed at 1.25 before stepping to 1.5");

      // Password manager extension loaded in CEF and kept its storage.
      pagesConn = await connect(join(run.data, "pages"));
      run.app.keep(pagesConn);
      const sw = await until(
        () =>
          pagesConn
            .contexts()
            .flatMap((c) => c.serviceWorkers())
            .find((w) => w.url().includes(KEEPER_ID)),
        "password-keeper service worker in CEF",
        30_000,
      );
      const extStored = await sw.evaluate(() => chrome.storage.local.get("migCheck"));
      console.log("MIGRATED_EXT_STORAGE", JSON.stringify(extStored));
      assert.equal(extStored.migCheck, "ext-ok", "password manager extension storage survived");

      // Record one new bookmark while on Chromium so rollback-after.mjs proves zero loss going back.
      await run.app.invoke("bookmark_add", {
        workspaceId: null,
        url: "https://harbour.example/after-chromium",
        title: "After Chromium",
      });

      await sleep(500);
      await pagesConn.close().catch(() => {});
      await run.close();
    });
  } finally {
    await pagesConn?.close().catch(() => {});
    server.close();
  }
});
