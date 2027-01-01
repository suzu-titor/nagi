// Runs on the published WebView2 Nagi (v0.10.x) right before updating to Chromium.
// Plants throw-away web state (cookie, localStorage, IndexedDB, per-site zoom, site permissions,
// UI localStorage, and password-manager extension storage) and hashes the original EBWebView files
// so migration-after.mjs can verify both carryover and untouched originals.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { sleep, until } from "./app.mjs";
import { connect } from "./engine.mjs";
import { part } from "./part.mjs";

const PORT = 41937;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const KEEPER_ID = "aeblfdkhhhdcdjpifhhbdiojplfjncoa";
const KEEPER_SRC = join(import.meta.dirname, "password-keeper");

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

async function startMigrationServer() {
  const server = createServer((req, res) => {
    const url = new URL(req.url, ORIGIN);
    if (url.pathname === "/set") {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.setHeader("set-cookie", "nagi_mig=harbour-cookie; Max-Age=86400; Path=/; SameSite=Lax");
      res.end(`<!doctype html><title>setting</title><script>
        (async () => {
          localStorage.setItem("nagi_mig_ls", "harbour-ls");
          await new Promise((resolve, reject) => {
            const req = indexedDB.open("nagi_mig_idb", 1);
            req.onupgradeneeded = () => req.result.createObjectStore("kv");
            req.onsuccess = () => {
              const tx = req.result.transaction("kv", "readwrite");
              tx.objectStore("kv").put("harbour-idb", "k");
              tx.oncomplete = () => { req.result.close(); resolve(); };
              tx.onerror = () => reject(tx.error);
            };
            req.onerror = () => reject(req.error);
          });
          document.title = "set-done";
        })();
      </script>`);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(PORT, "127.0.0.1", resolve));
  return server;
}

function plantKeeperWithStorage(data) {
  const dir = join(data, "extensions", KEEPER_ID, "0.0.1");
  mkdirSync(dir, { recursive: true });
  cpSync(KEEPER_SRC, dir, { recursive: true });
  const manifestPath = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.permissions = [...new Set([...(manifest.permissions ?? []), "storage"])];
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  writeFileSync(join(data, "extensions", KEEPER_ID, "asked"), "");
}

part("migration-before", async ({ run, ui, step }) => {
  const server = await startMigrationServer();
  let tabId;
  let pagesConn;

  try {
    await step(
      "plant web cookie, localStorage, IndexedDB, zoom, permissions, and UI state",
      async () => {
        await run.start({ agent: false });

        // Remember a UI localStorage setting on tauri.localhost.
        await run.app.ui.evaluate(() => localStorage.setItem("nagi.notebooks.view", "map"));

        // Plant the password-keeper extension with storage permission and select 1Password.
        plantKeeperWithStorage(run.data);
        const settings = await run.app.invoke("settings_load");
        await run.app.invoke("settings_save", {
          settings: {
            ...settings,
            welcomed: true,
            privacy: { ...settings.privacy, passwords: "onepassword" },
          },
        });

        // Use a temporary workspace so update-before.mjs's project and saved tab titles stay untouched.
        const tempDir = run.folder("mig-site");
        const project = await run.app.invoke("workspace_open_folder", { path: tempDir });
        await ui.openProject(project.name);
        const page = await ui.newTab(`${ORIGIN}/set`);
        await until(
          async () => (await page.title()) === "set-done",
          "storage & cookie written",
          20_000,
        );
        const gotCookie = await page.evaluate(() => document.cookie);
        assert.ok(gotCookie.includes("nagi_mig=harbour-cookie"), "cookie set in WebView2");

        const tabs = await run.app.invoke("tab_list", { workspaceId: project.id });
        tabId = tabs.find((t) => t.url.startsWith(ORIGIN))?.id;
        assert.ok(tabId, "migration tab found in tab_list");

        // Set per-site zoom to 1.25x (two steps up from 1.0: 1.1 -> 1.25).
        await run.app.invoke("browser_zoom", { id: tabId, step: "in" });
        const zoomed = await run.app.invoke("browser_zoom", { id: tabId, step: "in" });
        assert.equal(zoomed, 1.25);

        // Set non-default site permissions (popups live in nagi.db, notifications in WebView2).
        await run.app.invoke("permissions_set", {
          origin: ORIGIN,
          kind: "popups",
          state: "allow",
        });
        await run.app.invoke("permissions_set", {
          origin: ORIGIN,
          kind: "notifications",
          state: "allow",
        });

        // Wait for the password-keeper service worker and write an extension storage entry.
        pagesConn = await connect(join(run.data, "pages"));
        run.app.keep(pagesConn);
        const sw = await until(
          () =>
            pagesConn
              .contexts()
              .flatMap((c) => c.serviceWorkers())
              .find((w) => w.url().includes(KEEPER_ID)),
          "password-keeper service worker in WebView2",
          25_000,
        );
        await sw.evaluate(() => chrome.storage.local.set({ migCheck: "ext-ok" }));
        const stored = await sw.evaluate(() => chrome.storage.local.get("migCheck"));
        assert.equal(stored.migCheck, "ext-ok");

        // Close and forget the temporary workspace so update-after.mjs sees the exact workspace/tab list.
        await ui.address().focus();
        await run.app.ui.keyboard.press("Control+w");
        await until(
          async () =>
            !(await run.app.invoke("tab_list", { workspaceId: project.id })).some(
              (t) => t.id === tabId,
            ),
          "temporary migration tab closed",
        );
        await ui.command("close project");
        await run.app.ui.waitForSelector(".gr");
        await run.app.invoke("workspace_forget", { id: project.id });
        await sleep(1000);
        await pagesConn.close().catch(() => {});
        await run.close();
      },
    );

    await step("hash original WebView2 files and record non-secret diagnostics", async () => {
      const eb = join(run.data, "pages", "EBWebView");
      const files = [
        "Last Version",
        "Local State",
        join("Default", "Preferences"),
        join("Default", "Network", "Cookies"),
      ];
      const hashes = {};
      for (const rel of files) {
        const full = join(eb, rel);
        if (existsSync(full)) hashes[rel] = sha256(full);
      }

      // Non-secret structural diagnostics for CI verification (never logs cookie values or keys).
      const lastVersion = existsSync(join(eb, "Last Version"))
        ? readFileSync(join(eb, "Last Version"), "utf8").trim()
        : null;
      const localState = existsSync(join(eb, "Local State"))
        ? JSON.parse(readFileSync(join(eb, "Local State"), "utf8"))
        : {};
      const osCryptKeys = Object.keys(localState.os_crypt ?? {});
      const prefs = existsSync(join(eb, "Default", "Preferences"))
        ? JSON.parse(readFileSync(join(eb, "Default", "Preferences"), "utf8"))
        : {};
      const excKeys = Object.keys(prefs.profile?.content_settings?.exceptions ?? {});
      const diag = {
        lastVersion,
        osCryptKeys,
        hasCookiesFile: existsSync(join(eb, "Default", "Network", "Cookies")),
        hasLocalStorage: existsSync(join(eb, "Default", "Local Storage", "leveldb")),
        hasIndexedDb: existsSync(join(eb, "Default", "IndexedDB")),
        hasExtStorage: existsSync(join(eb, "Default", "Local Extension Settings", KEEPER_ID)),
        permissionExceptionKeys: excKeys,
      };
      console.log("WEBVIEW2_DIAG", JSON.stringify(diag));

      const out = process.env.NAGI_MIGRATION_STATE;
      if (out) writeFileSync(out, JSON.stringify({ hashes, diag }, null, 2));
      assert.ok(diag.hasCookiesFile, "WebView2 wrote Cookies file");
      assert.ok(diag.hasLocalStorage, "WebView2 wrote Local Storage");
    });
  } finally {
    await pagesConn?.close().catch(() => {});
    server.close();
  }
});
