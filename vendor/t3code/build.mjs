/*
 * Makes Nagi's Build space from upstream T3 Code: gets the pinned commit, applies our patches,
 * builds its client and server, and lays out what ships in one folder.
 *
 *   node vendor/t3code/build.mjs [--work <folder>] [--out <folder>] [--from <step>] [--only <step>]
 *
 * Needs git. The Node and pnpm of source.json are fetched next to the work folder and checked,
 * unless `--node <node.exe>` and `--pnpm <pnpm.mjs>`, or NAGI_NODE and NAGI_PNPM, say where they
 * are. See README.md. On Linux, for a look at the service there, say `--node` and `--out`.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rename } from "./names.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const source = JSON.parse(readFileSync(join(here, "source.json"), "utf8"));

const given = (name, otherwise) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? otherwise : process.argv[at + 1];
};
const work = resolve(given("work", join(root, ".local/t3code")));
const out = resolve(given("out", join(root, "src-tauri/t3code")));
const tools = `${work}-tools`;
const node = resolve(given("node", process.env.NAGI_NODE ?? join(tools, "node.exe")));
const pnpm = given("pnpm", process.env.NAGI_PNPM ?? join(tools, "package/bin/pnpm.mjs"));
const memory = "--max-old-space-size=3072";

/*
 * What upstream loads from node_modules at run time and Nagi does not ship: voice models, reading
 * aloud and the sign-in keys of its desktop app. Each is imported only when it is used.
 */
const LEFT_OUT = [
  "transcribe-cpp",
  "onnxruntime-node",
  "onnxruntime-common",
  "@breezystack/lamejs",
  "speech-rule-engine",
  "@clerk/electron-passkeys",
];

function run(program, args, cwd, env = {}) {
  console.log(`> ${[program, ...args].join(" ").slice(0, 160)}`);
  const result = spawnSync(program, args, {
    cwd,
    stdio: "inherit",
    env: {
      ...process.env,
      // Its scripts start `node` by name: this one, not whichever is installed.
      PATH: `${dirname(node)}${delimiter}${process.env.PATH}`,
      NODE_OPTIONS: memory,
      CI: "1",
      ...env,
    },
  });
  if (result.status !== 0) throw new Error(`${program} ended with ${result.status}`);
}
const git = (...args) =>
  execFileSync("git", ["-C", work, ...args], { encoding: "utf8", maxBuffer: 1 << 28 }).trim();

async function fetched(url, kind, expected) {
  console.log(`get ${url}`);
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
  const bytes = Buffer.from(await answer.arrayBuffer());
  const [name, encoding] = kind;
  if (createHash(name).update(bytes).digest(encoding) !== expected) {
    throw new Error(`${url} is not what source.json expects`);
  }
  return bytes;
}

const steps = {
  /** The Node that also ships, and the pnpm upstream is installed with. */
  async tools() {
    mkdirSync(tools, { recursive: true });
    if (!existsSync(node)) {
      const { version, sha256, linux } = source.node;
      const from = `https://nodejs.org/dist/v${version}`;
      if (process.platform === "linux") {
        // Named as on Windows, so that Nagi looks for one file. Upstream's scripts ask for `node`.
        const folder = `node-v${version}-linux-x64`;
        const packed = join(tools, "node.tar.xz");
        const url = `${from}/${folder}.tar.xz`;
        writeFileSync(packed, await fetched(url, ["sha256", "hex"], linux));
        const inside = `${folder}/bin/node`;
        execFileSync("tar", ["-xJf", packed, "--strip-components=2", inside], { cwd: tools });
        cpSync(join(tools, "node"), node);
      } else {
        const url = `${from}/win-x64/node.exe`;
        writeFileSync(node, await fetched(url, ["sha256", "hex"], sha256));
      }
    }
    if (!existsSync(pnpm)) {
      const { version, integrity } = source.pnpm;
      const url = `https://registry.npmjs.org/pnpm/-/pnpm-${version}.tgz`;
      const packed = join(tools, "pnpm.tgz");
      const expected = integrity.replace("sha512-", "");
      writeFileSync(packed, await fetched(url, ["sha512", "base64"], expected));
      execFileSync("tar", ["-xzf", "pnpm.tgz"], { cwd: tools });
    }
  },

  /** The pinned commit and nothing else, so what we build is what was read. */
  get() {
    if (!existsSync(join(work, ".git"))) {
      mkdirSync(work, { recursive: true });
      execFileSync("git", ["init", "-q", work]);
      git("remote", "add", "origin", source.repository);
      git("config", "core.autocrlf", "false");
      git("config", "core.longpaths", "true");
    }
    try {
      git("cat-file", "-e", `${source.commit}^{commit}`);
    } catch {
      run("git", ["-C", work, "fetch", "--depth", "1", "origin", source.commit]);
    }
    git("checkout", "-q", "--force", "--detach", source.commit);
    git("clean", "-fdq", "--", "apps", "packages", "scripts");
    if (git("rev-parse", "HEAD") !== source.commit) throw new Error("not the pinned commit");
  },

  patch() {
    for (const name of readdirSync(join(here, "patches")).sort()) {
      if (!name.endsWith(".patch")) continue;
      console.log(`patch ${name}`);
      git("apply", "--whitespace=nowarn", join(here, "patches", name));
    }
    console.log(`${rename(work)} files say Nagi`);
  },

  install() {
    const version = execFileSync(node, ["--version"], { encoding: "utf8" }).trim();
    if (version !== `v${source.node.version}`) {
      throw new Error(`needs Node ${source.node.version}, this is ${version}`);
    }
    const wanted = ["t3...", "@t3tools/web...", "@t3tools/monorepo", "@t3tools/scripts..."];
    const args = ["install", "--frozen-lockfile", "--ignore-scripts"];
    args.push(`--os=${process.platform}`, "--cpu=x64");
    // A store of its own, so that nothing of the person's is used or changed.
    const store = process.env.NAGI_PNPM_STORE ?? join(tools, "store");
    args.push(`--store-dir=${store}`);
    run(node, [pnpm, ...args, ...wanted.flatMap((name) => ["--filter", name])], work);
  },

  web() {
    wearIcon();
    // Not through pnpm, which would first install everything again if its store has moved.
    run(node, ["--run", "build"], join(work, "apps/web"), { T3CODE_WEB_SOURCEMAP: "0" });
  },

  server() {
    run(node, ["scripts/cli.ts", "build"], join(work, "apps/server"));
  },

  /** node.exe, the built server with its client, and the few packages it loads from disk. */
  bundle() {
    rmSync(out, { recursive: true, force: true });
    mkdirSync(join(out, "node_modules"), { recursive: true });
    cpSync(node, join(out, "node.exe"));
    cpSync(join(work, "apps/server/dist"), join(out, "dist"), {
      recursive: true,
      filter: (path) => !path.endsWith(".map"),
    });
    const server = JSON.parse(readFileSync(join(work, "apps/server/package.json"), "utf8"));
    // The server reads its own name and version from here.
    const { name, version, type } = server;
    writeFileSync(join(out, "package.json"), JSON.stringify({ name, version, type }));
    const packages = externals(server);
    for (const [name, from] of packages) copyPackage(name, from);
    cpSync(join(work, "LICENSE"), join(out, "LICENSE"));
    writeFileSync(join(out, "source.json"), JSON.stringify(source, null, 2));
    console.log(`${packages.size} packages, ${Math.round(size(out) / 1e6)} MB in ${out}`);
  },

  /**
   * The database a new person begins with, made by the service itself. Making it takes many seconds
   * on a slow PC, so it ships. It has nothing in it but its own structure, or this step fails.
   */
  async database() {
    const home = join(tools, "fresh");
    rmSync(home, { recursive: true, force: true });
    mkdirSync(home, { recursive: true });
    const env = { T3CODE_HOME: home, T3CODE_TELEMETRY_ENABLED: "false", DO_NOT_TRACK: "1" };
    run(join(out, "node.exe"), [join(out, "dist/bin.mjs"), "auth", "session", "list"], home, env);
    const { DatabaseSync } = await import("node:sqlite");
    const made = join(home, "userdata/statev2.sqlite");
    const db = new DatabaseSync(made);
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const count = (table) => db.prepare(`SELECT count(*) AS n FROM "${table}"`).get().n;
    const filled = db
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
      .all()
      .map(({ name }) => name)
      .filter((name) => count(name) > 0);
    console.log(`filled: ${filled.map((name) => `${name} (${count(name)})`).join(", ")}`);
    const unknown = filled.filter((name) => !STRUCTURE.some((known) => known.test(name)));
    for (const name of unknown) console.log(name, db.prepare(`SELECT * FROM "${name}"`).all());
    db.close();
    if (unknown.length) throw new Error(`the new database has something in ${unknown.join(", ")}`);
    cpSync(made, join(out, "fresh.sqlite"));
    rmSync(home, { recursive: true, force: true });
    console.log(`${Math.round(statSync(join(out, "fresh.sqlite")).size / 1000)} kB`);
  },
};

/**
 * Tables that have rows before anybody has used it: which changes were made to the database, how far
 * the lists of conversations are (at 0), and what SQLite keeps for itself and for its searches.
 */
const STRUCTURE = [
  /^effect_sql_migrations$/,
  /^orchestration_v2_projection_metadata$/,
  /^sqlite_/,
  /_search_(?:config|data|idx|docsize)$/,
];

/** Nagi's icon in place of upstream's, whose name and logo are their makers' own. */
function wearIcon() {
  const ico = readFileSync(join(root, "src-tauri/icons/icon.ico"));
  // Its pictures are listed at the start: their length is 8 bytes into an entry, the place 12.
  const pictures = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
    const entry = 6 + i * 16;
    const start = ico.readUInt32LE(entry + 12);
    return ico.subarray(start, start + ico.readUInt32LE(entry + 8));
  }).filter((picture) => picture.subarray(1, 4).toString("latin1") === "PNG");
  const [largest] = pictures.sort((a, b) => b.length - a.length);
  if (!largest) throw new Error("icon.ico has no PNG in it");
  const folder = join(work, "apps/web/public");
  for (const name of readdirSync(folder)) {
    if (name.endsWith(".ico")) writeFileSync(join(folder, name), ico);
    else if (name.endsWith(".png")) writeFileSync(join(folder, name), largest);
    else if (name.endsWith(".webmanifest")) {
      const manifest = JSON.parse(readFileSync(join(folder, name), "utf8"));
      writeFileSync(
        join(folder, name),
        JSON.stringify({ ...manifest, name: "Nagi", short_name: "Nagi" }),
      );
    }
  }
}

const own = (name) => LEFT_OUT.some((left) => name === left || name.startsWith(`@${left}/`));

/** A package as Node finds it from the one that needs it, with all it needs in turn. */
function externals(server) {
  const prefixes = readFileSync(join(work, "scripts/lib/cli-external-packages.ts"), "utf8");
  const listed = [...prefixes.matchAll(/^ {2}"([^"]+)",$/gm)].map((match) => match[1]);
  const found = new Map();
  const add = (name, from) => {
    if (found.has(name) || own(name)) return;
    const folder = locate(name, from);
    if (folder === null) return;
    found.set(name, folder);
    const { dependencies = {}, optionalDependencies = {} } = JSON.parse(
      readFileSync(join(folder, "package.json"), "utf8"),
    );
    for (const next of Object.keys({ ...dependencies, ...optionalDependencies })) add(next, folder);
  };
  for (const name of Object.keys(server.dependencies)) {
    if (listed.some((prefix) => name.startsWith(prefix))) add(name, join(work, "apps/server"));
  }
  return found;
}

function locate(name, from) {
  for (let at = realpathSync(from); ; at = dirname(at)) {
    const folder = join(at, "node_modules", name);
    if (existsSync(join(folder, "package.json"))) return realpathSync(folder);
    if (at === dirname(at)) return null;
  }
}

/** Without what only its makers need, and without the binaries of other systems. */
function copyPackage(name, from) {
  const skip =
    /(?:^|[\\/])(?:node_modules|src|test|tests|docs|doc|examples|deps|third_party|\.github)(?:[\\/]|$)|\.(?:map|md|markdown|ts|cts|mts|pdb|lib|exp|obj|c|cc|cpp|h|hpp|gyp|gypi)$/i;
  const other =
    process.platform === "win32"
      ? /(?:darwin|linux|freebsd|openbsd|android|musl|win32[-_](?:arm64|ia32))/i
      : /(?:darwin|win32|freebsd|openbsd|android|musl|linux[-_](?:arm|ia32))/i;
  cpSync(from, join(out, "node_modules", name), {
    recursive: true,
    dereference: true,
    filter: (path) => {
      const inside = path.slice(from.length);
      if (/licen[cs]e|notice/i.test(inside)) return true;
      return !skip.test(inside) && !(other.test(inside) && !/\.(?:js|cjs|mjs|json)$/.test(inside));
    },
  });
}

function size(path) {
  const info = statSync(path);
  if (!info.isDirectory()) return info.size;
  return readdirSync(path).reduce((sum, name) => sum + size(join(path, name)), 0);
}

const order = Object.keys(steps);
const only = given("only");
const first = given("from", order[0]);
for (const step of only ? [only] : order.slice(order.indexOf(first))) {
  const began = Date.now();
  console.log(`\n== ${step}`);
  await steps[step]();
  console.log(`== ${step}: ${Math.round((Date.now() - began) / 1000)} s`);
}
