// Builds nagi-setup.exe, the installer people download, around the plain one that
// `pnpm build` leaves in the target folder. Run it after that.
//   pnpm build:setup [name of the program, when it is not nagi]
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const target = resolve(process.env.CARGO_TARGET_DIR ?? join(root, "src-tauri/target"));
const name = process.argv[2] ?? "nagi";
const version =
  process.env.NAGI_VERSION ??
  JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8")).version;
const bundle = join(target, "release/bundle/nsis");
const plain = join(bundle, `${name}_${version}_x64-setup.exe`);
const sizeOf = (path) =>
  statSync(path).isDirectory()
    ? readdirSync(path).reduce((sum, one) => sum + sizeOf(join(path, one)), 0)
    : statSync(path).size;
// Build's service, which a Nagi can be made without.
const service = join(target, "release/t3code");
const size =
  sizeOf(join(target, "release", `${name}.exe`)) + (existsSync(service) ? sizeOf(service) : 0);

// Nothing of Visual C++ has to be there before it.
const alone = "-Ctarget-feature=+crt-static";
const { CARGO_ENCODED_RUSTFLAGS: flags } = process.env;
const env = {
  ...process.env,
  CARGO_ENCODED_RUSTFLAGS: flags ? `${flags}\x1f${alone}` : alone,
  CARGO_TARGET_DIR: join(target, "setup"),
  NAGI_SETUP: plain,
  // The Chromium edition is many files, and says itself which of them takes the longest.
  NAGI_SIZE: process.env.NAGI_SIZE ?? String(size),
  NAGI_LARGEST: process.env.NAGI_LARGEST ?? `${name}.exe`,
  NAGI_LARGEST_SIZE: process.env.NAGI_LARGEST_SIZE ?? String(size),
  NAGI_NAME: name,
};
const { status } = spawnSync("cargo", ["build", "--release", "--locked"], {
  cwd: join(root, "setup"),
  env,
  stdio: "inherit",
});
if (status) process.exit(status);
const made = join(bundle, `${name}-setup.exe`);
copyFileSync(join(target, "setup/release/nagi-setup.exe"), made);
console.log(`${made}  ${(statSync(made).size / 1e6).toFixed(1)} MB`);
