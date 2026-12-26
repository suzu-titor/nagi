import type { Permission } from "../../lib/contracts";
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
