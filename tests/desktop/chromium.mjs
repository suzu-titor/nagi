// What Nagi on its own Chromium promises beyond the shared tests: it contacts
// nobody by itself, takes no extensions meant for Chrome, and does not run
// without its sandbox. Skipped for the WebView2 build.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { repo } from "./app.mjs";

const exe = resolve(process.env.NAGI_EXE ?? join(repo, "src-tauri/target/release/nagi.exe"));
const skip = !existsSync(join(dirname(exe), "libcef.dll")) && "this build uses WebView2";
/** Chromium starts most of its own requests in the first seconds. */
const IDLE = 30_000;

function start(args, chromium) {
  const data = mkdtempSync(join(tmpdir(), "nagi-chromium-"));
  const ready = join(data, "ready");
  const child = spawn(exe, args, {
    env: {
      ...process.env,
      NAGI_DATA_DIR: data,
      NAGI_READY_FILE: ready,
      NAGI_CHROMIUM_ARGUMENTS: JSON.stringify(chromium(data)),
    },
    stdio: "ignore",
  });
  const stop = () => {
    spawnSync("taskkill", ["/F", "/T", "/PID", String(child.pid)], { stdio: "ignore" });
    try {
      rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // Windows may hold a file of an ended process for minutes. It is in the temp folder.
    }
  };
  const shown = async (limit) => {
    const end = Date.now() + limit;
    while (!existsSync(ready) && Date.now() < end) await sleep(100);
    return existsSync(ready);
  };
  return { data, child, stop, shown };
}

/** The log of a browser that is still running lacks its last lines. */
function netlog(file) {
  const text = readFileSync(file, "utf8");
  const end = text.lastIndexOf("},\n");
  return JSON.parse(`${text.slice(0, end)}}]}`).events;
}

test("a fresh copy left alone contacts nobody and takes no extension", { skip }, async () => {
  const app = start([], (data) => [
    `--log-net-log=${join(data, "netlog.json")}`,
    "--net-log-capture-mode=Everything",
  ]);
  try {
    assert.ok(await app.shown(60_000), "the interface appears");
    await sleep(IDLE);
    const events = netlog(join(app.data, "netlog.json"));
    assert.ok(events.length > 100, "the log was written");
    const hosts = new Set();
    for (const { params } of events) {
      if (/^(https?|wss?):/.test(params?.url ?? "")) hosts.add(new URL(params.url).hostname);
    }
    assert.ok(hosts.delete("tauri.localhost"), "the interface itself is in the log");
    hosts.delete("127.0.0.1");
    assert.deepEqual([...hosts], []);

    const profiles = join(app.data, "chromium");
    for (const name of readdirSync(profiles)) {
      const file = join(profiles, name, "Secure Preferences");
      if (!existsSync(file)) continue;
      const found = JSON.parse(readFileSync(file, "utf8")).extensions?.settings ?? {};
      // 5 is a part of Chromium itself, such as its PDF viewer.
      const foreign = Object.values(found).filter((extension) => extension.location !== 5);
      assert.equal(foreign.length, 0, `extensions in ${name}`);
      assert.ok(!existsSync(join(profiles, name, "Extensions")), `extension files in ${name}`);
    }
  } finally {
    app.stop();
  }
});

test("asking for no sandbox never shows a window without one", { skip }, async () => {
  const typed = start(["--no-sandbox"], () => []);
  const inside = start([], () => ["--no-sandbox"]);
  try {
    assert.equal(await inside.shown(12_000), false, "no interface without a sandbox");
    assert.equal(typed.child.exitCode, 1, "it ends at once");
  } finally {
    typed.stop();
    inside.stop();
  }
});
