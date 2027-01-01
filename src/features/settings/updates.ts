/** Looking for a new version once a day, and putting it in place when the person says so. */
import { createSignal, onCleanup, onMount } from "solid-js";
import { settings } from "../../lib/app-state";
import type { UpdateStatus } from "../../lib/commands/update";
import { AppError, call, on } from "../../lib/ipc";
import { GENERAL } from "../../lib/prefs/use";
import { askMain, comeHome, isMain } from "../../lib/windows";
import { showToast } from "../../ui";
import { attempt } from "../shell/data";
import { unlessAtWork } from "../windows/at-work";
import { saveAll } from "../windows/save";
import { openSettings } from "./state";

/** Not while the first window is still being drawn. */
const FIRST = 30_000;
const DAY = 24 * 60 * 60 * 1000;

export const [update, setUpdate] = createSignal<UpdateStatus | null>(null);
export type Doing = "asking" | "fetching" | "installing" | null;
export const [doing, setDoing] = createSignal<Doing>(null);
export const [percent, setPercent] = createSignal(0);
/** Why the last look or download did not work. */
export const [failed, setFailed] = createSignal<string | null>(null);

const said = new Set<string>();

async function step(what: Doing, work: () => Promise<UpdateStatus>): Promise<boolean> {
  if (doing()) return false;
  setDoing(what);
  setFailed(null);
  try {
    setUpdate(await work());
    return true;
  } catch (e) {
    setFailed(e instanceof AppError ? e.message : "That did not work. Try again later.");
    return false;
  } finally {
    setDoing(null);
  }
}

export const lookForUpdate = () => step("asking", () => call("update_check"));

/** Fetches the installer, then saves everything and hands over to it. */
export async function installUpdate(): Promise<void> {
  if (!isMain()) return askMain("installUpdate");
  setPercent(0);
  if (!update()?.found?.ready && !(await step("fetching", () => call("update_fetch")))) return;
  unlessAtWork("Update", () => void install());
}
async function install(): Promise<void> {
  const home = await comeHome().catch(() => false);
  if (!home || (await saveAll()) > 0) {
    showToast("Something you wrote could not be saved. Update Nagi once it is.", { error: true });
    return;
  }
  setDoing("installing");
  await attempt("Couldn't start the update", () => call("update_install"));
  setDoing(null);
}

/** Says so once for each version. Nothing is fetched before the person asks for it. */
async function quietly(): Promise<void> {
  if (!(settings()?.general ?? GENERAL).updates || !(await lookForUpdate())) {
    // A PC without a connection is no news.
    setFailed(null);
    return;
  }
  const version = update()?.found?.version;
  if (!version || said.has(version)) return;
  said.add(version);
  showToast(`Nagi ${version} is out`, {
    key: "update",
    action: { label: "Show", run: () => openSettings("general") },
  });
}

export function useUpdates(): void {
  onMount(() => {
    const first = setTimeout(() => void quietly(), FIRST);
    const daily = setInterval(() => void quietly(), DAY);
    const progress = on("update:progress", setPercent);
    onCleanup(() => {
      clearTimeout(first);
      clearInterval(daily);
      void progress.then((stop) => stop());
    });
  });
}
