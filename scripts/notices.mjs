// Writes THIRD_PARTY_NOTICES.md from what ships in the Windows app.
// With --check, writes nothing and fails if the committed file is out of date.
import { exec } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = join(root, "THIRD_PARTY_NOTICES.md");

// Permissive licences, and the usual one for fonts. Anything else is called out.
const ordinary = new Set([
  "0BSD",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "CC0-1.0",
  "ISC",
  "MIT",
  "MIT-0",
  "OFL-1.1",
  "Public domain",
  "Unicode-3.0",
  "Unlicense",
  "Zlib",
]);
const isUnusual = (licence) =>
  licence.split(/\s+(?:OR|AND|WITH)\s+|[()/]/).some((id) => id && !ordinary.has(id.trim()));

const t3code = JSON.parse(readFileSync(join(root, "vendor/t3code/source.json"), "utf8"));

const run = async (command) => {
  const options = { cwd: root, maxBuffer: 64 * 1024 * 1024 };
  return (await promisify(exec)(command, options)).stdout;
};
const read = (path) =>
  readFileSync(path, "utf8")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/^\n+|\s+$/g, "");
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (list) =>
  list.sort((a, b) => byText(a.name, b.name) || byText(a.version, b.version));

// The licence and notice files a package carries. SPDX summaries are not texts.
const licenceFile = /^(licen[cs]e|copying|notice|copyright|unlicense)([-_.].*)?$/i;
const licenceTexts = async (dir, recursive) =>
  (await readdir(dir, { recursive, withFileTypes: true }))
    .filter((f) => f.isFile() && licenceFile.test(f.name) && !/\.(spdx|rs|js|ts)$/.test(f.name))
    .map((f) => join(f.parentPath, f.name))
    .sort((a, b) => byText(relative(dir, a), relative(dir, b)))
    .map(read);

const webUrl = (address) => {
  if (!address) return undefined;
  const url = address
    .replace(/^git\+/, "")
    .replace(/^(git|ssh):\/\/(git@)?/, "https://")
    .replace(/^git@([^:]+):/, "https://$1/")
    .replace(/^github:/, "https://github.com/")
    .replace(/\.git(?=$|#)/, "");
  return url.includes("://") ? url : `https://github.com/${url}`;
};

async function npmPackages() {
  const report = JSON.parse(await run("pnpm licenses list --prod --json"));
  const found = Object.values(report).flatMap((entries) =>
    entries.flatMap(({ license, paths }) =>
      paths.map(async (dir) => {
        const pkg = JSON.parse(read(join(dir, "package.json")));
        return {
          name: pkg.name,
          version: pkg.version,
          licence: license,
          url:
            webUrl(pkg.homepage || pkg.repository?.url || pkg.repository) ??
            `https://www.npmjs.com/package/${pkg.name}`,
          texts: await licenceTexts(dir, false),
        };
      }),
    ),
  );
  return sorted(await Promise.all(found));
}

async function rustCrates(project) {
  const cargo = (command, options) =>
    run(
      `cargo ${command} --locked --manifest-path ${project}/Cargo.toml ${options}` +
        " x86_64-pc-windows-msvc",
    );
  // The tree says which crates are compiled: metadata alone also lists some
  // optional ones that are never switched on. Metadata has the details.
  const [tree, meta] = await Promise.all([
    cargo("tree", "--edges normal --prefix none --format {p} --target"),
    cargo("metadata", "--format-version 1 --filter-platform").then(JSON.parse),
  ]);
  const compiled = new Set(
    tree.split("\n").map((line) => line.split(" ", 2).join(" ").replace(" v", " ")),
  );
  const found = meta.packages
    .filter((p) => compiled.has(`${p.name} ${p.version}`) && !meta.workspace_members.includes(p.id))
    .map(async (p) => {
      const dir = dirname(p.manifest_path);
      // Crates often carry other people's code deeper down, with its own licence.
      const texts = await licenceTexts(dir, true);
      if (p.license_file) texts.push(read(join(dir, p.license_file)));
      return {
        name: p.name,
        version: p.version,
        licence: p.license ?? (p.license_file ? "See licence file" : "Not declared"),
        url: webUrl(p.repository || p.homepage) ?? `https://crates.io/crates/${p.name}`,
        texts,
      };
    });
  return sorted(await Promise.all(found));
}

// What ships without being listed by either package manager.
function otherMaterial() {
  const folder = join(root, "assets/licences");
  const claimed = [];
  const asset = (file) => {
    claimed.push(file);
    return read(join(folder, file));
  };
  const vite = join(root, "node_modules/vite");
  const list = [
    {
      name: "Newsreader letterforms, redrawn as the nagi wordmark and icon",
      licence: "OFL-1.1",
      url: "https://github.com/productiontype/Newsreader",
      texts: [asset("Newsreader-OFL.txt")],
    },
    {
      name: "App marks from Simple Icons (15.22.0 and 16.42.0), copied as paths; the marks belong to their owners",
      licence: "CC0-1.0",
      url: "https://github.com/simple-icons/simple-icons",
      texts: [asset("SimpleIcons-CC0.txt")],
    },
    {
      name: "Logos of AI assistants from Lobe Icons (1.107.0), copied as paths; the logos belong to their owners",
      licence: "MIT",
      url: "https://github.com/lobehub/lobe-icons",
      texts: [asset("LobeIcons-MIT.txt")],
    },
    {
      name: `T3 Code (${t3code.version}) by T3 Tools Inc., changed by the patches in vendor/t3code, which Build is made from`,
      licence: "MIT",
      url: "https://github.com/pingdotgg/t3code",
      texts: [read(join(root, "vendor/t3code/licenses/t3code.txt"))],
    },
    {
      name: `Node.js (${t3code.node.version}), which runs Build's service, with what it contains`,
      licence: "MIT",
      url: "https://github.com/nodejs/node",
      texts: [read(join(root, "vendor/t3code/licenses/node.txt"))],
    },
    {
      name: "Microsoft Edge WebView2 loader, linked in by webview2-com-sys",
      licence: "BSD-3-Clause",
      url: "https://www.nuget.org/packages/Microsoft.Web.WebView2",
      texts: [asset("WebView2-SDK.txt")],
    },
    {
      name: "SQLite, compiled in by libsqlite3-sys",
      licence: "Public domain",
      url: "https://sqlite.org/copyright.html",
      texts: [],
    },
    {
      name: "Rust standard library, used under Apache-2.0 (text below)",
      licence: "MIT OR Apache-2.0",
      url: "https://github.com/rust-lang/rust",
      texts: [],
    },
    {
      name: "Vite module preload helper, added to the built interface",
      version: JSON.parse(read(join(vite, "package.json"))).version,
      licence: "MIT",
      url: "https://github.com/vitejs/vite",
      // Vite's file goes on to list what the build tool itself bundles.
      texts: [read(join(vite, "LICENSE.md")).split("\n# Licenses of bundled")[0].trim()],
    },
  ];
  const unclaimed = readdirSync(folder).filter((file) => !claimed.includes(file));
  if (unclaimed.length) {
    throw new Error(`Describe assets/licences/${unclaimed.join(", ")} in scripts/notices.mjs`);
  }
  return list;
}

const label = (c) => (c.version ? `${c.name} ${c.version}` : c.name);
const table = (list) =>
  [
    "| Name | Version | Licence | Project |",
    "| --- | --- | --- | --- |",
    ...list.map((c) => `| ${c.name} | ${c.version ?? ""} | ${c.licence} | <${c.url}> |`),
  ].join("\n");

// One entry per wording; differences in wrapping and indentation do not count.
function licenceSections(components) {
  const groups = new Map();
  for (const component of components) {
    for (const text of component.texts) {
      const key = text.replace(/\s+/g, " ");
      if (!groups.has(key)) groups.set(key, { text, users: new Set() });
      groups.get(key).users.add(label(component));
    }
  }
  return [...groups.values()].map(({ text, users }, i) => {
    const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
    const fence = "`".repeat(longest + 1);
    return `### Text ${i + 1}\n\nUsed by: ${[...users].join(", ")}\n\n${fence}text\n${text}\n${fence}`;
  });
}

const [npm, ofApp, ofSetup] = await Promise.all([
  npmPackages(),
  rustCrates("src-tauri"),
  rustCrates("setup"),
]);
const known = new Set(ofApp.map((c) => `${c.name} ${c.version}`));
const crates = sorted([...ofApp, ...ofSetup.filter((c) => !known.has(`${c.name} ${c.version}`))]);
const other = otherMaterial();
const all = [...npm, ...crates, ...other];

const unusual = all.filter((c) => isUnusual(c.licence));
const unlicensed = [...npm, ...crates].filter((c) => c.texts.length === 0);
const bullets = (list) =>
  list.length ? list.map((c) => `- ${label(c)}: ${c.licence}`).join("\n") : "None.";
const mpl = crates.filter((c) => c.licence.includes("MPL-2.0"));

const notices = `# Third-party notices

<!-- Generated by scripts/notices.mjs. Do not edit; run \`pnpm notices\`. -->

This file lists other people's work that ships in the Windows app: production
npm packages, the Rust crates built for x86_64 Windows (including procedural
macros, whose output ends up in the app) and for its installer, fonts and other
bundled material.

Nagi's own code and artwork are under the MIT licence in the file LICENSE. What is
listed here keeps its own licence. Names and marks belong to their owners.

## Build

Build is based on the open source T3 Code by T3 Tools Inc. (MIT). Nagi is
unofficial and not affiliated with or endorsed by them. The packages that are
part of it are listed with their licence texts in Build itself, under Settings,
About, View licenses.

## Licences to look at

### Copyleft or unusual

${bullets(unusual)}

The Mozilla Public License 2.0 applies file by file. Nagi uses these crates
unmodified, and the source of each exact version is available here:

${mpl.map((c) => `- ${label(c)}: <https://crates.io/crates/${c.name}/${c.version}>`).join("\n")}

### No licence text in the published package

These declare a licence but ship no copy of it, so no text of theirs appears
below.

${bullets(unlicensed)}

### The installer

The program that installs Nagi carries an installer built with NSIS
(<https://nsis.sourceforge.io/License>), which is under the zlib/libpng licence,
with its LZMA compression code under CPL-1.0 and a linking exception. Its texts
are not reproduced here.

### Filter lists and blocking resources

Nagi ships only its own short list of well-known ad and tracker hosts, under
the MIT licence in LICENSE. EasyList, EasyPrivacy, uBlock Origin's lists and
Peter Lowe's list are fetched by the program at run time from their official
addresses. They are not in the repository or the Windows app.

- EasyList and EasyPrivacy: GPL-3.0 or CC BY-SA 3.0, The EasyList authors
  (<https://easylist.to/pages/licence.html>)
- uBlock Origin filters (uAssets): GPL-3.0
  (<https://github.com/uBlockOrigin/uAssets/blob/master/LICENSE>)
- Peter Lowe's ad and tracking server list: McRae General Public License
  (<https://pgl.yoyo.org/adservers/>)

Nagi ships its own MIT stubs for redirect filters (empty script, empty page, a
blank pixel). Brave's adblock-resources
(<https://github.com/brave/adblock-resources>) are not fetched yet. The
repository is MPL-2.0; some files keep other terms of their own.

## npm packages

${table(npm)}

## Rust crates

${table(crates)}

## Fonts, bundled code and other material

Inter, JetBrains Mono and Newsreader ship as the \`@fontsource-variable\`
packages above.

${table(other)}

## Licence texts

${licenceSections(all).join("\n\n")}
`;

if (process.argv.includes("--check")) {
  const current = existsSync(output) ? readFileSync(output, "utf8").replace(/\r\n/g, "\n") : "";
  if (current !== notices) {
    console.error("THIRD_PARTY_NOTICES.md is out of date. Run: pnpm notices");
    process.exit(1);
  }
} else {
  writeFileSync(output, notices);
  console.log(`${npm.length} npm packages, ${crates.length} crates, ${other.length} other items`);
  console.log(`Copyleft or unusual:\n${bullets(unusual)}`);
  console.log(`No licence text in the package:\n${bullets(unlicensed)}`);
}
