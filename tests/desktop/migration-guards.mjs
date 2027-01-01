// Verifies on throw-away profiles that a newer or damaged WebView2 profile never crashes or
// corrupts CEF: Nagi starts cleanly with a working empty profile and leaves originals untouched.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { launch, pathWithoutAgents, until } from "./app.mjs";
import { CHROMIUM } from "./engine.mjs";

const skip = !CHROMIUM && "only applies to Chromium Nagi";
const sha256 = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

async function startSimplePage() {
  const server = createServer((_req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end("<!doctype html><title>guard-ok</title><p>working</p>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  return { server, url };
}

async function runGuardCase(t, name, seed, expectedStatus) {
  const data = mkdtempSync(join(tmpdir(), `nagi-guard-${name}-`));
  const output = mkdtempSync(join(tmpdir(), `nagi-guard-out-${name}-`));
  const { server, url } = await startSimplePage();
  t.after(() => {
    server.close();
    rmSync(data, { recursive: true, force: true });
    rmSync(output, { recursive: true, force: true });
  });

  const originals = seed(data);
  const hashesBefore = Object.fromEntries(originals.map((f) => [f, sha256(f)]));

  const app = await launch({ data, output, path: pathWithoutAgents() });
  try {
    // Working empty profile: Nagi opens, opens the sample project and loads a web page cleanly.
    await app.openSample();
    await app.ui.locator("#nagi-address").fill(url);
    await app.ui.locator("#nagi-address").press("Enter");
    const page = await app.page((p) => p.url() === url, "guard test page");
    await until(async () => (await page.title()) === "guard-ok", "page rendered in empty profile");

    const marker = join(data, "chromium", ".webview2-migration.json");
    assert.ok(existsSync(marker), "migration marker written");
    const report = JSON.parse(readFileSync(marker, "utf8"));
    console.log(`GUARD_${name.toUpperCase()}`, JSON.stringify(report));
    assert.equal(report.status, expectedStatus);
    assert.equal(report.cookiesWritten, 0);
    assert.deepEqual(report.localStorageProfiles, []);
    assert.equal(report.noticeShown, true, "user was told in plain words");
  } finally {
    await app.close();
  }

  for (const [file, before] of Object.entries(hashesBefore)) {
    assert.equal(sha256(file), before, `original file must stay untouched: ${file}`);
  }
}

test("a newer WebView2 profile leaves a working empty CEF profile and original untouched", {
  skip,
}, async (t) => {
  await runGuardCase(
    t,
    "newer",
    (data) => {
      const eb = join(data, "pages", "EBWebView");
      const ls = join(eb, "Default", "Local Storage", "leveldb");
      const net = join(eb, "Default", "Network");
      mkdirSync(ls, { recursive: true });
      mkdirSync(net, { recursive: true });
      const files = [
        [join(eb, "Last Version"), "999.0.0.1"],
        [join(eb, "Default", "Preferences"), "{}"],
        [join(ls, "CURRENT"), "MANIFEST-000001\n"],
        [join(ls, "MANIFEST-000001"), "newer-manifest-bytes"],
        [join(net, "Cookies"), "newer-cookie-db-bytes"],
      ];
      for (const [file, body] of files) writeFileSync(file, body);
      return files.map(([file]) => file);
    },
    "skipped_newer",
  );
});

test("a damaged WebView2 profile leaves a working empty CEF profile and original untouched", {
  skip,
}, async (t) => {
  await runGuardCase(
    t,
    "damaged",
    (data) => {
      const eb = join(data, "pages", "EBWebView");
      const ls = join(eb, "Default", "Local Storage", "leveldb");
      const net = join(eb, "Default", "Network");
      mkdirSync(ls, { recursive: true });
      mkdirSync(net, { recursive: true });
      const files = [
        [join(eb, "Last Version"), "120.0.0.1"],
        [join(eb, "Default", "Preferences"), "{not valid json"],
        [join(ls, "CURRENT"), "MISSING-MANIFEST\n"],
        [join(net, "Cookies"), "not a sqlite database"],
      ];
      for (const [file, body] of files) writeFileSync(file, body);
      return files.map(([file]) => file);
    },
    "skipped_damaged",
  );
});
