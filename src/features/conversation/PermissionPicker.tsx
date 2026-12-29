import { createSignal, Show } from "solid-js";
import { session } from "../../lib/app-state";
import type { Permission } from "../../lib/contracts";
import { Icon, Popover, Segmented } from "../../ui";
import { newBuild } from "../t3";
import { AFTERWARDS, asks, PERMISSIONS, permissionSays, permissionWords } from "./permission";
import { placeNow } from "./place";
import { activeRun, chosenProvider, draft, permission, providers, setPermission } from "./state";

/** What each build at work began with, if it was changed since. */
const began = new Map<string, Permission>();

const working = () => {
  const run = activeRun();
  return run?.mode === "build" ? run : undefined;
};
/** What a build in the new Build may do is chosen there, in its own conversation. */
const chosenThere = () => newBuild() && session.layout !== "build" && !working();
/** Whether there is something to choose, or a choice to leave that this assistant can't keep. */
export const choosesPermission = () => {
  if (chosenThere()) return false;
  const at = working()?.provider;
  const who = at ? providers()?.find((p) => p.id === at) : chosenProvider();
  // While the list is still being fetched, the name alone says enough.
  const known = who ? asks(who) : at !== "codex";
  return (working() !== undefined || draft().mode === "build") && (known || permission() === "all");
};

/** The choice itself, with what it means. In brief it is a single line. */
export function PermissionChoice(props: { brief?: boolean }) {
  const now = () => permissionWords(permission());
  /** Browse and Research only ever build in Nagi's copy. */
  const place = () => (session.layout === "build" ? placeNow().kind : "copy");
  const choose = (to: Permission) => {
    const run = working();
    if (run && !began.has(run.id)) began.set(run.id, permission());
    void setPermission(to);
  };
  /** Claude Code is told once, when it starts, whether changes to files are asked about. */
  const later = () => {
    const run = working();
    const first = run && began.get(run.id);
    return run?.provider === "claude" && permission() === "all" && first && first !== "all";
  };
  return (
    <div class="cv-permissions" data-brief={props.brief ? "" : undefined}>
      <Segmented
        label="What this build may do"
        value={permission()}
        options={PERMISSIONS.map(({ value, icon, label }) => ({ value, icon, label }))}
        onChange={choose}
      />
      <p aria-live="polite">
        <strong>{now()?.label}</strong>
        <Show when={!props.brief}>{permissionSays(permission(), place())}</Show>
      </p>
      <Show when={later() || !props.brief}>
        <p class="cv-hint">
          {later()
            ? "This build goes on changing files without asking. Your next message has this choice in full."
            : AFTERWARDS[place()]}
        </p>
      </Show>
    </div>
  );
}

/** How much a build may do by itself. For this conversation; the settings say it for new ones. */
export function PermissionPicker(props: {
  /** Where the keyboard goes when it closes. The button, if nothing is said. */
  onDone?: () => void;
}) {
  let anchor!: HTMLSpanElement;
  const [open, setOpen] = createSignal(false);
  const now = () => permissionWords(permission());

  return (
    <Show when={choosesPermission()}>
      <span ref={anchor} class="cv-permission">
        <button
          type="button"
          class="cv-provider"
          data-shortcut="permissions"
          aria-haspopup="dialog"
          aria-expanded={open()}
          aria-label={`Permissions: ${now()?.label}`}
          title={session.layout === "build" ? undefined : now()?.says}
          onClick={() => setOpen((v) => !v)}
        >
          <Icon name={now()?.icon ?? "lock"} size={14} />
          <span class="cv-wide">{now()?.short}</span>
        </button>
        <Show when={open()}>
          <Popover
            anchor={anchor}
            align="start"
            label="Permissions"
            size="small"
            onClose={() => {
              setOpen(false);
              props.onDone?.();
            }}
          >
            <h2>Permissions</h2>
            <PermissionChoice />
          </Popover>
        </Show>
      </span>
    </Show>
  );
}
