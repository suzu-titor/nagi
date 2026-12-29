// Says whether the Chromium in this edition is older than the one Chrome's users have.
//   node src-cef/behind.mjs
// Ends with 0 when it is current, 1 when it is behind and 2 when that could not be found out.
// It asks Chrome's and CEF's public release lists and sends nothing about this computer.
import { CEF } from "./versions.mjs";

const RELEASES = "https://chromiumdash.appspot.com/fetch_releases?platform=Windows&num=30&channel=";
const BUILDS = "https://cef-builds.spotifycdn.com/index.json";
const DAY = 86_400_000;

const numbers = (version) => version.split(".").map(Number);
/** Above 0 when `a` is newer. */
export function compare(a, b) {
  const [x, y] = [numbers(a), numbers(b)];
  const at = x.findIndex((n, i) => n !== y[i]);
  return at < 0 ? 0 : x[at] - y[at];
}
export const chromiumOf = (cef) => cef.split("+chromium-")[1];

/**
 * @param releases what Chrome published: { version, milestone, time }, stable and extended stable
 * @param builds   what CEF offers for Windows: { cef_version, chromium_version, channel }
 */
export function judge(ours, releases, builds, now = Date.now()) {
  const milestone = numbers(ours)[0];
  const branch = releases
    .filter((r) => r.milestone === milestone && compare(r.version, ours) > 0)
    .sort((a, b) => a.time - b.time);
  const newest = releases
    .map((r) => r.version)
    .sort(compare)
    .at(-1);
  const stable = builds.filter((b) => b.channel === "stable");
  const newer = stable.filter((b) => compare(b.chromium_version, ours) > 0);
  const best = (list) =>
    list.sort((a, b) => compare(a.chromium_version, b.chromium_version)).at(-1);
  // A branch that Chrome no longer mends gets no more news, which must not look like good news.
  const last = Math.max(0, ...releases.filter((r) => r.milestone === milestone).map((r) => r.time));
  const ended = newest && numbers(newest)[0] > milestone && now - last > 28 * DAY;
  return {
    behind: branch.length > 0 || Boolean(ended),
    ended: Boolean(ended),
    missed: branch.map((r) => r.version),
    days: branch.length ? Math.floor((now - branch[0].time) / DAY) : 0,
    newest,
    sameBranch: best(newer.filter((b) => numbers(b.chromium_version)[0] === milestone)),
    otherBranch: best(newer),
  };
}

async function read(url) {
  const answer = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!answer.ok) throw new Error(`${new URL(url).host} answered ${answer.status}`);
  return answer.json();
}

async function main() {
  const ours = chromiumOf(CEF);
  const [stable, extended, all] = await Promise.all([
    read(`${RELEASES}Stable`),
    read(`${RELEASES}Extended`),
    read(BUILDS),
  ]);
  const releases = [...stable, ...extended];
  if (!releases.length) throw new Error("Chrome's list is empty");
  const said = judge(ours, releases, all.windows64.versions);
  console.log(`Ours:   Chromium ${ours} (CEF ${CEF.split("+")[0]})`);
  console.log(`Newest: Chromium ${said.newest}`);
  if (said.missed.length) {
    console.log(`Missed on our branch, the first ${said.days} days ago: ${said.missed.join(", ")}`);
  }
  if (said.ended) console.log("Chrome no longer mends our branch. Move to a newer one.");
  if (said.sameBranch) console.log(`CEF to take: ${said.sameBranch.cef_version}`);
  else if (said.behind) {
    console.log("CEF has nothing newer on our branch yet.");
    if (said.otherBranch) console.log(`On another branch: ${said.otherBranch.cef_version}`);
  }
  console.log(said.behind ? "Behind: a security update is due." : "Current.");
  process.exitCode = said.behind ? 1 : 0;
}

if (import.meta.main) {
  await main().catch((error) => {
    console.error(`Could not find out: ${error.message}`);
    process.exitCode = 2;
  });
}
