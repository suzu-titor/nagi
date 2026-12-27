import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { newIn } from "./changelog.mjs";

const read = (file) => readFileSync(file, "utf8");
const version = process.env.VERSION;
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
  throw new Error("Enter the release version as major.minor.patch, without a v.");
}
const cargo = read("src-tauri/Cargo.toml")
  .split(/^\[package\]\s*$/m)[1]
  ?.split(/^\[/m)[0];
for (const [file, actual] of [
  ["package.json", JSON.parse(read("package.json")).version],
  ["src-tauri/Cargo.toml", cargo?.match(/^version\s*=\s*"([^"]+)"/m)?.[1]],
  ["src-tauri/tauri.conf.json", JSON.parse(read("src-tauri/tauri.conf.json")).version],
  ["src-cef/tauri.conf.json", JSON.parse(read("src-cef/tauri.conf.json")).version],
]) {
  if (actual !== version) throw new Error(`Expected ${version} in ${file}, found ${actual}.`);
}

/** Each edition asks for a list of its own, so that neither is ever replaced by the other. */
const EDITIONS = {
  nagi: { target: "src-tauri/target", output: "release-files", list: "latest.json" },
  "nagi-chromium": {
    target: process.env.CARGO_TARGET_DIR ?? "src-cef/target",
    output: "release-files-chromium",
    list: "latest-chromium.json",
  },
};

function collect(trial, name = "nagi") {
  const { target: built, output, list } = EDITIONS[name];
  const target = join(built, "release");
  const bundle = join(target, "bundle/nsis");
  const installer = `${name}_${version}_x64-setup.exe`;
  mkdirSync(output);
  const files = [`${name}-setup.exe`, installer];
  // The Chromium edition is many files, and its program alone starts nothing.
  if (name === "nagi") files.unshift("nagi.exe");
  if (!trial) files.push(`${installer}.sig`);
  for (const file of files) {
    copyFileSync(join(file === "nagi.exe" ? target : bundle, file), join(output, file));
  }
  if (!trial) {
    const signature = read(join(output, `${installer}.sig`)).trim();
    if (!signature) throw new Error("The updater signature is empty. Check the signing key.");
    const url = `https://github.com/suzu-titor/nagi/releases/download/v${version}/${installer}`;
    const manifest = {
      version,
      notes: newIn(version),
      pub_date: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
      platforms: { "windows-x86_64": { signature, url } },
    };
    writeFileSync(join(output, list), `${JSON.stringify(manifest, null, 2)}\n`);
    files.push(list);
  }
  const sums = files.map((file) => {
    const bytes = readFileSync(join(output, file));
    if (!bytes.length) throw new Error(`${file} is empty. Check the build output.`);
    return `${createHash("sha256").update(bytes).digest("hex")}  ${file}\n`;
  });
  writeFileSync(join(output, "SHA256SUMS"), sums.join(""));
}

if (process.argv[2] === "collect") collect(process.env.TRIAL === "true", process.argv[3]);
