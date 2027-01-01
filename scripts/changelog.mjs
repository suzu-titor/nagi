/** What the updater says about a version: its part of CHANGELOG.md, as plain text. */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Nagi cuts longer notes off. */
const MAX = 4000;

export function newIn(version, text = readFileSync("CHANGELOG.md", "utf8")) {
  const part = text
    .replaceAll("\r\n", "\n")
    .split(/^## /m)
    .find((p) => p.startsWith(`${version},`));
  if (!part) throw new Error(`CHANGELOG.md says nothing about ${version}.`);
  const all = part
    .slice(part.indexOf("\n"))
    .replace(/^### /gm, "")
    .replace(/\n{2,}(?=- )/g, "\n")
    .trim();
  // Each line begins with a sentence that stands for the rest, and the rest is shown after the update.
  const notes = all.length > MAX ? all.replace(/^(- .*?[.!?])\s.*$/gm, "$1") : all;
  if (!notes || notes.length > MAX)
    throw new Error(`The notes of ${version} have ${notes.length} characters, not 1 to ${MAX}.`);
  return notes;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.stdout.write(newIn(process.argv[2]));
