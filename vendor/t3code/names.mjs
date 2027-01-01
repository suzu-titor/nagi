/*
 * Upstream names itself in some hundred sentences, on the page and in what the server tells people
 * and agents. Patching each would break with every update, so the name is changed by rule here.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Names of other things: its makers, their other products, and the sentence that credits them. */
const KEEP = /T3 (?:Tools|Chat|Connect|Stack)\b|open source T3 Code|T3 Code on the other computer/g;

export function renamed(text) {
  const kept = [];
  return text
    .replace(KEEP, (name) => `\uE000${kept.push(name) - 1}\uE000`)
    .replace(/\bT3 Code\b/g, "Nagi")
    .replace(/\bT3(?='s\b| (?=[a-z]))/g, "Nagi")
    .replace(/\uE000(\d+)\uE000/g, (_, at) => kept[at]);
}

const PLACES = [
  "apps/web/src",
  "apps/server/src",
  "packages/client-runtime/src",
  "packages/contracts/src",
  "packages/provider-core/src",
  "packages/shared/src",
];

function* files(folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) yield* files(path);
    // Translations are looked up by the English sentence, so a changed one is shown in English.
    else if (/\.(?:ts|tsx|html)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) yield path;
  }
}

/** Changes the names in a checkout and says in how many files. */
export function rename(checkout) {
  let changed = 0;
  for (const place of PLACES) {
    for (const path of files(join(checkout, place))) {
      const text = readFileSync(path, "utf8");
      const next = renamed(text);
      if (next === text) continue;
      writeFileSync(path, next);
      changed++;
    }
  }
  return changed;
}
