// Prepares vendor/tauri-runtime-cef: the published crate with patches/ applied.
// Checks the crate against the checksum crates.io recorded for it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NAME = "tauri-runtime-cef";
const VERSION = "3.0.0-alpha.8";
const SHA256 = "3aaac5fa0bccbf7394e7380706079a83d0f145cf2d5047cdde90c52ccda531c8";

const here = import.meta.dirname;
const vendor = join(here, "vendor");
const target = join(vendor, NAME);

const answer = await fetch(`https://static.crates.io/crates/${NAME}/${NAME}-${VERSION}.crate`);
if (!answer.ok) throw new Error(`crates.io answered ${answer.status}`);
const crate = Buffer.from(await answer.arrayBuffer());
const sum = createHash("sha256").update(crate).digest("hex");
if (sum !== SHA256) throw new Error(`${NAME} ${VERSION} is not the expected file: ${sum}`);

rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
const file = join(vendor, `${NAME}.crate`);
writeFileSync(file, crate);
execFileSync("tar", ["-xzf", `${NAME}.crate`, "-C", NAME, "--strip-components=1"], { cwd: vendor });
rmSync(file);
// Cargo would take this one for the lock file of a separate workspace.
rmSync(join(target, "Cargo.lock"), { force: true });
execFileSync(
  "git",
  [
    "-c",
    "core.autocrlf=false",
    "apply",
    "--whitespace=nowarn",
    `--directory=src-cef/vendor/${NAME}`,
    `src-cef/patches/${NAME}.patch`,
  ],
  { cwd: join(here, ".."), stdio: "inherit" },
);
console.log(`${NAME} ${VERSION} is ready`);
