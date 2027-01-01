// Makes the installers of the Chromium edition from what build.mjs built. Runs nothing of it.
//   node src-cef/package.mjs
// CEF_PATH is the folder sdk.mjs made, CARGO_TARGET_DIR where the build is.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { quiet, target } from "./build.mjs";
import { edition, nsisDefines } from "./edition.mjs";

const here = import.meta.dirname;
const ed = edition();
const NAME = ed.name;
const cef = process.env.CEF_PATH;
if (!cef) throw new Error("CEF_PATH does not say where CEF is.");
const release = join(target, "release");
const files = join(target, "chromium-files");

/** What CEF needs to run, and what its licence asks for. The rest is for building. */
const PARTS = [
  "chrome_100_percent.pak",
  "chrome_200_percent.pak",
  "chrome_elf.dll",
  "d3dcompiler_47.dll",
  "dxcompiler.dll",
  "icudtl.dat",
  "libcef.dll",
  "resources.pak",
  "v8_context_snapshot.bin",
  "vk_swiftshader.dll",
  "vk_swiftshader_icd.json",
  "vulkan-1.dll",
];
const NOTICES = { "LICENSE.txt": "CEF-LICENSE.txt", "CREDITS.html": "CHROMIUM-CREDITS.html" };
/** Grammatical-gender paks are used on Android 14+, not Windows. Keeping base paks preserves all locales. */
const UNUSED_LOCALE = /_(?:FEMININE|MASCULINE|NEUTER)\.pak$/i;

rmSync(files, { recursive: true, force: true });
mkdirSync(files, { recursive: true });
for (const name of PARTS) copyFileSync(join(cef, name), join(files, name));
for (const [from, to] of Object.entries(NOTICES)) copyFileSync(join(cef, from), join(files, to));
// Chromium speaks the language of Windows in its own dialogs.
cpSync(join(cef, "locales"), join(files, "locales"), {
  recursive: true,
  filter: (src) => !UNUSED_LOCALE.test(basename(src)),
});
// Build's service, which vendor/t3code/build.mjs makes. Without it Nagi has its earlier Build.
const service = process.env.NAGI_BUILD_DIR ?? join(here, "../src-tauri/t3code");
if (existsSync(join(service, "node.exe"))) {
  cpSync(service, join(files, "t3code"), { recursive: true });
} else console.log("This package comes without the service of Build.");
// CEF's program loads the library that has its own name, and that is what puts Chromium's
// sandbox around the pages.
copyFileSync(join(release, "nagi.dll"), join(files, `${NAME}.dll`));
const program = join(release, `${NAME}.exe`);
copyFileSync(join(cef, "bootstrap.exe"), program);
const dress = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(here, "dress.ps1")];
execFileSync("powershell.exe", [...dress, "-From", join(release, "nagi.dll"), "-To", program], {
  stdio: "inherit",
});

// One entry for each file, so that taking Nagi away takes away exactly these.
const all = readdirSync(files, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
const resources = {};
let size = statSync(program).size;
for (const file of all) {
  const path = join(file.parentPath, file.name);
  const inside = path.slice(files.length + 1).replaceAll("\\", "/");
  resources[path.replaceAll("\\", "/")] = inside;
  size += statSync(path).size;
}
const generatedHooks = join(target, "chromium-hooks.nsh");
writeFileSync(
  generatedHooks,
  `${nsisDefines(ed)}\n!include "${join(here, "staging.nsh")}"\n`,
);
const settings = join(target, "chromium-bundle.json");
const bundleConfig = {
  ...(ed.tauriConfig ?? {}),
  bundle: {
    ...(ed.tauriConfig?.bundle ?? {}),
    resources,
    windows: {
      ...(ed.tauriConfig?.bundle?.windows ?? {}),
      nsis: {
        ...(ed.tauriConfig?.bundle?.windows?.nsis ?? {}),
        installerHooks: generatedHooks,
      },
    },
  },
};
writeFileSync(settings, JSON.stringify(bundleConfig));
const { version } = JSON.parse(readFileSync(join(here, "tauri.conf.json"), "utf8"));

const signed = Boolean(process.env.TAURI_SIGNING_PRIVATE_KEY);
const configs = ["--config", settings];
if (signed) configs.push("--config", join(here, "../src-tauri/tauri.release.json"));
const tauri = join(here, "../node_modules/@tauri-apps/cli/tauri.js");
execFileSync("node", [tauri, "bundle", "--bundles", "nsis", ...configs], {
  cwd: here,
  stdio: "inherit",
});

const largest = join(files, "libcef.dll");
execFileSync("node", [join(here, "../scripts/setup.mjs"), NAME], {
  stdio: "inherit",
  env: {
    ...quiet,
    NAGI_DISPLAY_NAME: ed.displayName,
    NAGI_VERSION: version,
    NAGI_SIZE: String(size),
    NAGI_LARGEST: basename(largest),
    NAGI_LARGEST_SIZE: String(statSync(largest).size),
  },
});

const mine = basename(homedir());
for (const file of [
  join(files, `${NAME}.dll`),
  program,
  join(release, `bundle/nsis/${NAME}-setup.exe`),
]) {
  const text = readFileSync(file);
  const said = [`\\${mine}\\`, `/${mine}/`].flatMap((name) => [
    Buffer.from(name, "latin1"),
    Buffer.from(name, "utf16le"),
  ]);
  if (said.some((name) => text.includes(name))) {
    throw new Error(`${basename(file)} names a folder of this computer.`);
  }
}
