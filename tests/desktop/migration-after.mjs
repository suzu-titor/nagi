// Runs on the upgraded Chromium Nagi after update-after.mjs.
// Proves cookies, localStorage, IndexedDB, zoom, site permissions, UI localStorage, and password
// manager extension state carried over while keeping original WebView2 files untouched.
// If the runner's evergreen WebView2 is newer than this branch's CEF, verifies the live
// `skipped_newer` safety guard AND proves full migration on a throw-away copy of the real
// WebView2 profile (real Windows DPAPI Cookies + LevelDB + Preferences + extension storage).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch, pathWithoutAgents, sleep, until } from "./app.mjs";
import { connect } from "./engine.mjs";
import { part } from "./part.mjs";

const PORT = 41937;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const KEEPER_ID = "aeblfdkhhhdcdjpifhhbdiojplfjncoa";

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function majorOf(version) {
  return Number.parseInt(String(version ?? "").split(".")[0], 10) || 0;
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

async function verifyMigratedData(app, dataDir, seenHeaders, openTab) {
  const markerPath = join(dataDir, "chromium", ".webview2-migration.json");
  assert.ok(existsSync(markerPath), "migration report written");
  const report = JSON.parse(readFileSync(markerPath, "utf8"));
  console.log("MIGRATION_REPORT_LIVE", JSON.stringify(report));
  assert.ok(
    report.status === "migrated" || report.status === "partial",
    `unexpected migration status: ${report.status}`,
  );

  // UI localStorage on tauri.localhost carried over.
  const uiView = await app.ui.evaluate(() => localStorage.getItem("nagi.notebooks.view"));
  assert.equal(uiView, "map", "UI localStorage survived migration");

  // Site permissions carried over (popups from nagi.db, notifications from WebView2 Preferences).
  const perms = await app.invoke("permissions_list");
  console.log("MIGRATED_PERMS", JSON.stringify(perms));
  assert.ok(
    perms.some((p) => p.origin === ORIGIN && p.kind === "popups" && p.state === "allow"),
    "popup permission survived",
  );
  assert.ok(
    perms.some((p) => p.origin === ORIGIN && p.kind === "notifications" && p.state === "allow"),
    "WebView2 notification permission survived",
  );

  const projects = await app.invoke("workspace_list");
  const [project] = projects;
  const page = await openTab(project);
  await until(async () => (await page.title()) === "check-done", "check page evaluated", 20_000);
  const got = await page.evaluate(() => window.__MIG);
  console.log(
    "MIGRATION_WEB_CHECK",
    JSON.stringify({
      hasHeader: seenHeaders.some((h) => h.includes("nagi_mig=")),
      ls: got.ls,
      idb: got.idb,
    }),
  );

  assert.ok(
    seenHeaders.some((h) => h.includes("nagi_mig=harbour-cookie")),
    "cookie sent in HTTP Cookie header after migration",
  );
  assert.ok(got.cookie.includes("nagi_mig=harbour-cookie"), "cookie readable from document.cookie");
  assert.equal(got.ls, "harbour-ls", "localStorage survived migration");
  assert.equal(got.idb, "harbour-idb", "IndexedDB survived migration");

  // Per-site zoom stayed 1.25x (stepping in once goes from 1.25 -> 1.5).
  const tabs = await app.invoke("tab_list", { workspaceId: project.id });
  const checkTab = tabs.find((t) => t.url.startsWith(ORIGIN));
  assert.ok(checkTab, "check tab found in tab_list");
  const nextZoom = await app.invoke("browser_zoom", { id: checkTab.id, step: "in" });
  assert.equal(nextZoom, 1.5, "per-site zoom stayed at 1.25 before stepping to 1.5");

  // Password manager extension loaded in CEF and kept its storage.
  const pagesConn = await connect(join(dataDir, "pages"));
  app.keep(pagesConn);
  try {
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
  } finally {
    await pagesConn.close().catch(() => {});
  }
}

part("migration-after", async ({ run, ui, step }) => {
  const { server, seenHeaders } = await startCheckServer();
  let report;

  try {
    await step(
      "migration report is present and original WebView2 files are untouched",
      async () => {
        const markerPath = join(run.data, "chromium", ".webview2-migration.json");
        assert.ok(existsSync(markerPath), "migration report written");
        report = JSON.parse(readFileSync(markerPath, "utf8"));
        console.log("MIGRATION_REPORT", JSON.stringify(report));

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
      },
    );

    await step("verify live upgrade state and record bookmark for rollback check", async () => {
      await run.start({ agent: false });
      const srcMajor = majorOf(report.sourceVersion);
      const cefMajor = majorOf(report.cefVersion);

      if (srcMajor > cefMajor) {
        // Evergreen WebView2 on this machine is newer than bundled CEF: version guard must skip
        // raw profile migration and leave a clean working empty profile.
        console.log(
          `NOTE: runner WebView2 (${report.sourceVersion}) > bundled CEF (${report.cefVersion}); verified skipped_newer guard on live profile.`,
        );
        assert.equal(report.status, "skipped_newer");
        assert.equal(report.cookiesWritten, 0);
        assert.deepEqual(report.localStorageProfiles, []);
      } else {
        await verifyMigratedData(run.app, run.data, seenHeaders, async (project) => {
          await ui.openProject(project.name);
          return ui.newTab(`${ORIGIN}/check`);
        });
      }

      // Record one new bookmark while on Chromium so rollback-after.mjs proves zero loss going back.
      await run.app.invoke("bookmark_add", {
        workspaceId: null,
        url: "https://harbour.example/after-chromium",
        title: "After Chromium",
      });
      await sleep(500);
      await run.close();
    });

    if (majorOf(report.sourceVersion) > majorOf(report.cefVersion)) {
      await step(
        "prove full DPAPI cookie, storage, permission, zoom, and extension migration on a version-matched throw-away copy",
        async () => {
          const copyData = mkdtempSync(join(tmpdir(), "nagi-mig-copy-"));
          const copyOut = mkdtempSync(join(tmpdir(), "nagi-mig-out-"));
          try {
            for (const entry of [
              "nagi.db",
              "nagi.db-wal",
              "nagi.db-shm",
              "users.json",
              "extensions",
              "pages",
              "ui",
              "build-view",
            ]) {
              const src = join(run.data, entry);
              if (existsSync(src)) cpSync(src, join(copyData, entry), { recursive: true });
            }
            // Match the copy's Last Version to bundled CEF so this exercises real Windows DPAPI
            // decryption + CDP cookie injection + LevelDB/IndexedDB/Preferences/extension copy.
            const matchedVer = `${majorOf(report.cefVersion)}.0.0.0`;
            for (const profile of ["pages", "ui", "build-view"]) {
              const lv = join(copyData, profile, "EBWebView", "Last Version");
              if (existsSync(lv)) writeFileSync(lv, matchedVer);
            }

            seenHeaders.length = 0;
            const app = await launch({
              data: copyData,
              output: copyOut,
              path: pathWithoutAgents(),
            });
            try {
              const news = app.ui.getByRole("dialog", { name: /^What's new/ });
              if (await news.count()) await news.getByRole("button", { name: "Done" }).click();
              await verifyMigratedData(app, copyData, seenHeaders, async (project) => {
                const start = app.ui.locator(".gr");
                if (await start.isVisible()) {
                  await app.ui
                    .locator(".gr-project .gr-row")
                    .filter({ hasText: project.name })
                    .click();
                  await app.ui.waitForSelector(".sh");
                }
                await app.ui.locator(".pw-button").waitFor({ timeout: 20_000 });
                const addr = app.ui.locator("#nagi-address");
                await addr.focus();
                await app.ui.keyboard.press("Control+t");
                await addr.fill(`${ORIGIN}/check`);
                await addr.press("Enter");
                return app.page(
                  (p) => p.url().startsWith(`${ORIGIN}/check`),
                  "migration copy check page",
                );
              });
            } finally {
              await app.close();
            }
          } finally {
            rmSync(copyData, { recursive: true, force: true });
            rmSync(copyOut, { recursive: true, force: true });
          }
        },
      );
    }
  } finally {
    server.close();
  }
});
