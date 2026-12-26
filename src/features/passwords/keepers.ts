/** Who can keep the person's passwords, and how far the chosen one has got. */
import { createSignal, onCleanup, onMount } from "solid-js";
import type { PasswordsStatus } from "../../lib/commands/system";
import { call, on } from "../../lib/ipc";
import type { Keeper } from "../../lib/prefs/use";

export interface KeeperChoice {
  id: Keeper;
  name: string;
  note: string;
  /** An extension of its maker's, with a window of its own. */
  manager?: boolean;
}

export const KEEPERS: readonly KeeperChoice[] = [
  {
    id: "nagi",
    name: "Nagi",
    note: "Offers to save a password when you sign in, and keeps it on this computer.",
  },
  {
    id: "bitwarden",
    name: "Bitwarden",
    note: "Its own extension, from the Chrome Web Store.",
    manager: true,
  },
  {
    id: "onepassword",
    name: "1Password",
    note: "Its own extension, from the Chrome Web Store.",
    manager: true,
  },
  {
    id: "protonpass",
    name: "Proton Pass",
    note: "Its own extension, from the Chrome Web Store.",
    manager: true,
  },
  {
    id: "none",
    name: "Somewhere else",
    note: "Nagi never offers to save one.",
  },
];

export const keeperChoice = (id: Keeper): KeeperChoice =>
  KEEPERS.find((k) => k.id === id) ?? (KEEPERS.at(-1) as KeeperChoice);

/** What the chosen manager is doing, or nothing when it is Nagi or none. */
export function sayStage(status: PasswordsStatus | null): string | undefined {
  if (!status || !keeperChoice(status.keeper).manager) return undefined;
  if (status.stage === "fetching") return `Downloading, ${status.percent}%`;
  if (status.stage === "here") return `Version ${status.version} is ready.`;
  if (status.stage === "failed") return status.why;
  return undefined;
}

/** Follows the core's word on it for as long as the caller is on screen. */
export function usePasswords(): {
  status: () => PasswordsStatus | null;
  retry: () => void;
} {
  const [status, setStatus] = createSignal<PasswordsStatus | null>(null);
  onMount(() => {
    // An event that came while the first answer was on its way is newer than it.
    let told = false;
    const stop = on("passwords:changed", (now) => {
      told = true;
      setStatus(now);
    });
    void call("passwords_status")
      .then((now) => told || setStatus(now))
      .catch(() => {});
    onCleanup(() => void stop.then((off) => off()));
  });
  return {
    status,
    retry: () =>
      void call("passwords_retry")
        .then(setStatus)
        .catch(() => {}),
  };
}
