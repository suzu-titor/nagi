import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("release.mjs", import.meta.url));
const installer = "nagi_1.2.3_x64-setup.exe";
const notes = 'Fixed\n- "Open" works.\n- $HOME stays.';

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "release-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const target = "src-tauri/target/release";
  const bundle = `${target}/bundle/nsis`;
  mkdirSync(join(cwd, bundle), { recursive: true });
  const own = "src-cef/target/release/bundle/nsis";
  mkdirSync(join(cwd, own), { recursive: true });
  const write = (file, data) => writeFileSync(join(cwd, file), data);
  write("package.json", '{"version":"1.2.3"}');
  write("src-tauri/tauri.conf.json", '{"version":"1.2.3"}');
  write("src-cef/tauri.conf.json", '{"version":"1.2.3"}');
  write("src-tauri/Cargo.toml", '[package]\r\nversion = "1.2.3"\r\n[dependencies]\r\n');
  write(
    "CHANGELOG.md",
    '# New\r\n\r\n## 1.2.3, today\r\n\r\n### Fixed\r\n\r\n- "Open" works.\r\n- $HOME stays.\r\n\r\n## 1.2.2, before\r\n\r\n- Old.\r\n',
  );
  write(`${target}/nagi.exe`, "app");
  write(`${bundle}/nagi-setup.exe`, "wrapper");
  write(`${bundle}/${installer}`, "installer");
  const read = (file, folder = "release-files") => readFileSync(join(cwd, folder, file), "utf8");
  const { CARGO_TARGET_DIR: _, ...env } = process.env;
  const run = (version, trial, ...edition) =>
    spawnSync(process.execPath, [script, "collect", ...edition], {
      cwd,
      encoding: "utf8",
      env: { ...env, VERSION: version, TRIAL: String(trial) },
    });
  return { write, read, run, bundle, own };
}

test("rejects a bad version or any mismatched manifest", (t) => {
  const { run, write } = fixture(t);
  assert.match(run("v1.2.3", true).stderr, /major.minor.patch/);
  for (const file of [
    "src-cef/tauri.conf.json",
    "src-tauri/tauri.conf.json",
    "src-tauri/Cargo.toml",
    "package.json",
  ]) {
    write(file, file.endsWith("toml") ? '[dependencies]\nversion = "1.2.3"' : "{}");
    assert.ok(run("1.2.3", true).stderr.includes(file));
  }
});

test("requires a signature outside trials", (t) => {
  const { run } = fixture(t);
  assert.match(run("1.2.3", false).stderr, /setup.exe.sig/);
});

for (const trial of [true, false]) {
  test(trial ? "trial skips updater files" : "updates use the plain installer", (t) => {
    const { run, read, write, bundle } = fixture(t);
    const files = ["nagi.exe", "nagi-setup.exe", installer];
    if (!trial) {
      write(`${bundle}/${installer}.sig`, "signature\r\n");
      files.push(`${installer}.sig`, "latest.json");
    }
    const result = run("1.2.3", trial);
    assert.equal(result.status, 0, result.stderr);
    const sums = files.map(
      (file) => `${createHash("sha256").update(read(file)).digest("hex")}  ${file}\n`,
    );
    assert.equal(read("SHA256SUMS"), sums.join(""));
    if (trial) {
      assert.throws(() => read("latest.json"), /ENOENT/);
      return;
    }
    const manifest = JSON.parse(read("latest.json"));
    assert.equal(manifest.notes, notes);
    assert.equal(manifest.version, "1.2.3");
    assert.deepEqual(manifest.platforms["windows-x86_64"], {
      signature: "signature",
      url: `https://github.com/suzu-titor/nagi/releases/download/v1.2.3/${installer}`,
    });
  });
}

test("the unified Chromium build uses Nagi's name and latest.json without a standalone exe", (t) => {
  const { run, read, write, own } = fixture(t);
  write(`${own}/nagi-setup.exe`, "wrapper");
  write(`${own}/${installer}`, "installer");
  write(`${own}/${installer}.sig`, "signature");
  const result = run("1.2.3", false, "nagi-cef");
  assert.equal(result.status, 0, result.stderr);
  const { platforms } = JSON.parse(read("latest.json", "release-files"));
  assert.ok(platforms["windows-x86_64"].url.endsWith(`/v1.2.3/${installer}`));
  assert.throws(() => read("nagi.exe", "release-files"), /ENOENT/);
  assert.throws(() => read("latest-chromium.json", "release-files"), /ENOENT/);
});

test("the side-by-side Chromium edition has files and an update list of its own", (t) => {
  const { run, read, write, own } = fixture(t);
  const name = "nagi-chromium_1.2.3_x64-setup.exe";
  write(`${own}/nagi-chromium-setup.exe`, "wrapper");
  write(`${own}/${name}`, "installer");
  write(`${own}/${name}.sig`, "signature");
  const result = run("1.2.3", false, "nagi-chromium");
  assert.equal(result.status, 0, result.stderr);
  const { platforms } = JSON.parse(read("latest-chromium.json", "release-files-chromium"));
  assert.ok(platforms["windows-x86_64"].url.endsWith(`/v1.2.3/${name}`));
  assert.throws(() => read("latest.json", "release-files-chromium"), /ENOENT/);
});

test("a long list of news goes into the updater as its short sentences", async () => {
  const { newIn } = await import("./changelog.mjs");
  const line = `- It is short. ${"And this explains it. ".repeat(20)}`.trim();
  const long = `# News\n\n## 1.2.3, today\n\n### Part\n\n${`${line}\n`.repeat(12)}\n## 1.2.2, before\n\n- Old.\n`;
  assert.equal(newIn("1.2.3", long), `Part\n${Array(12).fill("- It is short.").join("\n")}`);
  assert.equal(newIn("1.2.2", long), "- Old.");
});
