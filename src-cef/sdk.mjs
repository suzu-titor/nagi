// Puts a CEF build in the shape the Rust binding wants: everything of `Release` and
// `Resources` side by side, with the headers and the wrapper's source.
//   node src-cef/sdk.mjs <cef_binary_… folder> <new folder>
// CEF_PATH is then the new folder.
import { access, cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BINDING, INTERFACE } from "./versions.mjs";

const [from, to] = process.argv.slice(2);
if (!from || !to) throw new Error("Usage: node src-cef/sdk.mjs <CEF build> <new folder>");

const header = await readFile(join(from, "include/cef_api_versions.h"), "utf8");
const newest = /^#define CEF_API_VERSION_LAST CEF_API_VERSION_(\d+)/m.exec(header)?.[1];
if (newest !== INTERFACE) {
  throw new Error(`This CEF's newest interface is ${newest}, and the binding is for ${INTERFACE}.`);
}

await mkdir(to, { recursive: true });
const missing = (file) =>
  access(file).then(
    () => false,
    () => true,
  );
const parts = ["Release", "Resources"].flatMap(async (part) =>
  (await readdir(join(from, part))).map((name) => [join(from, part, name), join(to, name)]),
);
const files = (await Promise.all(parts)).flat();
for (const name of [
  "include",
  "libcef_dll",
  "cmake",
  "CMakeLists.txt",
  "LICENSE.txt",
  "CREDITS.html",
]) {
  files.push([join(from, name), join(to, name)]);
}
await Promise.all(files.map(([a, b]) => cp(a, b, { recursive: true })));
if (await missing(join(to, "libcef.dll"))) throw new Error("libcef.dll did not arrive");

// The binding refuses a CEF newer than the one it was made from. Within a branch the interface
// stays the same, which was just checked, and CEF checks it once more when Nagi starts.
const archive = {
  type: "minimal",
  name: `cef_binary_${BINDING}_windows64_minimal.tar.bz2`,
  sha1: "",
};
await writeFile(join(to, "archive.json"), JSON.stringify(archive));
console.log(`${to} is ready`);
