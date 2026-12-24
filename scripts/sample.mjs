// Makes a disposable project for trying Nagi: the tide timetable of an invented
// harbour, in its own Git repository, with one small feature left to add.
//
//   node scripts/sample.mjs <target folder>
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const template = fileURLToPath(new URL("sample", import.meta.url));
const history = [
  ["Add the harbour page and its styles", ["index.html", "styles.css"]],
  ["List the week's tides", ["app.js"]],
  ["Add the harbour guide", ["docs/guide.html"]],
  ["Describe the project and the next change", ["README.md"]],
];

const fail = (message) => {
  console.error(message);
  process.exit(1);
};
const [target] = process.argv.slice(2);
if (!target) fail("Usage: node scripts/sample.mjs <target folder>");
const folder = resolve(target);
if (existsSync(folder) && (!statSync(folder).isDirectory() || readdirSync(folder).length > 0)) {
  fail(`${target} already exists and is not an empty folder.`);
}

// GIT_ variables could point Git at another repository or identity.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
);
// The fixed dates give every copy the same history.
const git = (args, date) =>
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd: folder,
    env: { ...env, ...(date && { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }) },
    stdio: ["ignore", "ignore", "inherit"],
  });

mkdirSync(folder, { recursive: true });
git(["init", "--quiet", "--template=", "--initial-branch=main"]);
git(["config", "user.name", "Wrenmouth Sample"]);
git(["config", "user.email", "sample@wrenmouth.invalid"]);
git(["config", "core.autocrlf", "false"]);
for (const [i, [message, files]] of history.entries()) {
  for (const file of files) cpSync(join(template, file), join(folder, file));
  git(["add", "--force", ...files]);
  git(["commit", "--quiet", "--no-gpg-sign", "-m", message], `2026-04-0${i + 1}T09:00:00Z`);
}
console.log(`Sample project ready in ${target}. Its README describes the feature to add.`);
