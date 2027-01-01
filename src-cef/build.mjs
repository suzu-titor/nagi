// Builds the Chromium edition for release, with no path of this computer in it.
//   node src-cef/build.mjs
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { edition } from "./edition.mjs";

const here = import.meta.dirname;
const root = resolve(here, "..");
const home = homedir();
export const target = resolve(process.env.CARGO_TARGET_DIR ?? join(here, "target"));

/** What cargo and Visual C++ are told so that they write down no folder of this computer. */
export const quiet = {
  ...process.env,
  CARGO_TARGET_DIR: target,
  CARGO_ENCODED_RUSTFLAGS: [
    // These take the place of the ones in build-flags.toml.
    "-Ctarget-feature=+crt-static",
    `--remap-path-prefix=${join(home, ".cargo")}=cargo`,
    `--remap-path-prefix=${join(home, ".rustup")}=rustup`,
    `--remap-path-prefix=${root}=nagi`,
    `--remap-path-prefix=${home}=home`,
    "-Clink-arg=/PDBALTPATH:nagi.pdb",
  ].join("\x1f"),
  // The C++ in it names its own files in its messages. A backslash before the quote would undo it.
  CL: `${process.env.CL ?? ""} /d1trimfile:"${target}"`.trim(),
};

if (import.meta.main) {
  const ed = edition();
  // The library has the interface in it. One that is older than the rest would go unnoticed.
  const vite = join(root, "node_modules/vite/bin/vite.js");
  execFileSync("node", [vite, "build"], { cwd: root, stdio: "inherit" });
  const settings = ["--config", join(here, "build-flags.toml")];
  const project = ["--manifest-path", join(here, "Cargo.toml")];
  const features = ed.cargoFeatures.length ? ["--features", ed.cargoFeatures.join(",")] : [];
  const env = {
    ...quiet,
    NAGI_DISPLAY_NAME: ed.displayName,
    ...(ed.tauriConfig ? { TAURI_CONFIG: JSON.stringify(ed.tauriConfig) } : {}),
  };
  execFileSync(
    "cargo",
    [...settings, "build", "--release", "--lib", "--locked", ...features, ...project],
    {
      stdio: "inherit",
      env,
    },
  );
}
