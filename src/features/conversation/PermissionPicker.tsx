import { createSignal, Show } from "solid-js";
import type { Permission } from "../../lib/contracts";
import { Icon, Popover, Segmented } from "../../ui";
import { PERMISSIONS, permissionWords } from "./permission";
import { activeRun, chosenProvider, draft, permission, setPermission } from "./state";

/** What each build at work began with, if it was changed since. */
const began = new Map<string, Permission>();

/** How much a build may do by itself. For this conversation; the settings say it for new ones. */
export function PermissionPicker() {
  let anchor!: HTMLSpanElement;
  const [open, setOpen] = createSignal(false);
  const now = () => permissionWords(permission());
  const working = () => {
    const run = activeRun();
    return run?.mode === "build" ? run : undefined;
  };
  const who = () => working()?.provider ?? chosenProvider()?.id;
  // Codex never asks, so there is nothing to choose, except to leave a choice it can't keep.
  const matters = () =>
    (working() !== undefined || draft().mode === "build") &&
    (who() !== "codex" || permission() === "all");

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
    <Show when={matters()}>
      <span ref={anchor} class="cv-permission">
        <button
          type="button"
          class="cv-provider"
          aria-haspopup="dialog"
          aria-expanded={open()}
          aria-label={`Permissions: ${now()?.label}`}
          title={now()?.says}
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
            onClose={() => setOpen(false)}
          >
            <h2>Permissions</h2>
            <div class="cv-permissions">
              <Segmented
                label="What this build may do"
                value={permission()}
                options={PERMISSIONS.map(({ value, icon, label }) => ({ value, icon, label }))}
                onChange={choose}
              />
              <p aria-live="polite">
                <strong>{now()?.label}</strong>
                {now()?.says}
              </p>
              <p class="cv-hint">
                {later()
                  ? "This build goes on changing files without asking. Your next message has this choice in full."
                  : "Nothing reaches your project before you have reviewed it."}
              </p>
            </div>
          </Popover>
        </Show>
      </span>
    </Show>
  );
}
