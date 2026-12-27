import type { WorkPlace } from "../../lib/commands/build";
import type { AgentProvider, Permission } from "../../lib/contracts";
import type { IconName } from "../../ui";

/** What a build may do without asking, from the most careful to the least. */
export const PERMISSIONS: readonly {
  value: Permission;
  icon: IconName;
  label: string;
  /** In the message box, where there is little room. */
  short: string;
  says: string;
}[] = [
  {
    value: "all",
    icon: "lock",
    label: "Ask for everything",
    short: "Asks for everything",
    says: "Every command and every change to a file waits for you.",
  },
  {
    value: "edits",
    icon: "edit",
    label: "Ask before commands",
    short: "Asks before commands",
    says: "Files change freely in Nagi's copy of the project. Commands wait for you.",
  },
  {
    value: "auto",
    icon: "shieldOff",
    label: "Full autopilot",
    short: "Full autopilot",
    says: "Nothing waits. Commands run with your own rights on this computer, without asking.",
  },
];

export const permissionWords = (of: Permission) =>
  PERMISSIONS.find((p) => p.value === of) ?? PERMISSIONS[1];

/** Codex as it was never asks, so with it there is nothing to choose. */
export const asks = (p: AgentProvider | undefined) => p?.id !== "codex" || p.asksEdits;

/** In Build, where it depends on the folder that is worked in. */
export const permissionSays = (of: Permission, place: WorkPlace["kind"]) =>
  of === "edits" && place !== "copy"
    ? `Files change freely in the ${place === "project" ? "project folder" : "worktree"}. Commands wait for you.`
    : permissionWords(of)?.says;
export const AFTERWARDS: Record<WorkPlace["kind"], string> = {
  project: "Nagi keeps your files as they were before each message, so you can go back.",
  worktree: "Changes stay on their own branch until you merge them.",
  copy: "Nothing reaches your project before you have reviewed it.",
};
