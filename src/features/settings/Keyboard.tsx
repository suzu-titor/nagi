/** Every shortcut, and changing one by pressing the new keys. */
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import { Button } from "../../ui";
import { saveSettings } from "../shell/data";
import {
  comboFromEvent,
  combosOf,
  formatCombo,
  KEY_ACTIONS,
  type KeyAction,
  keyOwners,
  recordKeys,
  reservedReason,
  type ShortcutGroup,
  withKeys,
} from "../shell/shortcuts";
import { newBuild } from "../t3";
import { BuildSettingsRow } from "../t3/SettingsRow";
import { Group, Row } from "./parts";

const GROUPS: ShortcutGroup[] = ["Pages", "Tabs", "Window", "Go to a tab", "Modes", "Apps"];

/** Keys that belong to one part of Nagi and stay as they are. */
const FIXED = [
  { label: "Close what is open", keys: "Esc" },
  { label: "Open the link at the cursor, in a notebook", keys: "Ctrl+Enter" },
  { label: "Rename the chosen conversation", keys: "F2" },
];

const SAVE_FILE = { label: "Save the file, in the Build editor", keys: "Ctrl+S" };

interface Change {
  id: string;
  /** Why the keys just pressed were refused. */
  problem?: string;
  /** Keys that are someone else's, waiting to be taken or left. */
  wants?: string[];
  taken?: string;
}

const MODIFIERS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph"]);

export function KeyboardSettings() {
  const overrides = () => settings()?.keys ?? {};
  const [change, setChange] = createSignal<Change | null>(null);
  let stop: (() => void) | undefined;
  let row: HTMLElement | undefined;

  const end = () => {
    stop?.();
    stop = undefined;
    removeEventListener("pointerdown", outside, true);
  };
  function outside(e: PointerEvent) {
    if (!row?.contains(e.target as Node)) cancel();
  }
  const cancel = () => {
    end();
    setChange(null);
    row?.querySelector<HTMLElement>("button[data-change]")?.focus();
  };
  onCleanup(end);
  // Escape says no to the question, as it does while the keys are being pressed.
  createEffect(() => {
    if (!change()?.wants) return;
    const no = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    };
    addEventListener("keydown", no, true);
    onCleanup(() => removeEventListener("keydown", no, true));
  });

  const apply = (action: KeyAction, combos: readonly string[]) => {
    void saveSettings({ keys: withKeys(overrides(), action.id, combos) });
    cancel();
  };
  /** Takes the keys, unless another action has them: then the person decides. */
  const offer = (action: KeyAction, combos: readonly string[]) => {
    const owners = keyOwners(overrides(), action.id, combos);
    if (!owners.length) return apply(action, combos);
    stop?.();
    stop = undefined;
    const taken = owners
      .map(({ combo, owner }) => `${formatCombo(combo)} is “${owner.label}”`)
      .join(" and ");
    setChange({ id: action.id, wants: [...combos], taken });
    queueMicrotask(() => row?.querySelector<HTMLElement>("button[data-take]")?.focus());
  };

  const press = (action: KeyAction) => (e: KeyboardEvent) => {
    if (MODIFIERS.has(e.key) || e.repeat) return;
    const combo = comboFromEvent(e);
    if (combo === "escape") return cancel();
    if (combo === "backspace" || combo === "delete") return apply(action, []);
    const problem = reservedReason(combo);
    if (problem) setChange({ id: action.id, problem: `${formatCombo(combo)}: ${problem}` });
    else offer(action, [combo]);
  };

  const begin = (action: KeyAction, at: HTMLElement) => {
    end();
    row = at.closest<HTMLElement>(".st-row") ?? undefined;
    setChange({ id: action.id });
    stop = recordKeys(press(action));
    addEventListener("pointerdown", outside, true);
  };
  const reset = (action: KeyAction, at: HTMLElement) => {
    end();
    row = at.closest<HTMLElement>(".st-row") ?? undefined;
    addEventListener("pointerdown", outside, true);
    offer(action, action.keys);
  };

  const ActionRow = (props: { action: KeyAction }) => {
    const mine = () => {
      const now = change();
      return now?.id === props.action.id ? now : null;
    };
    const combos = () => combosOf(props.action.id, overrides());
    const note = () => {
      const now = mine();
      if (!now) return undefined;
      if (now.wants) return `${now.taken}. Use these keys for “${props.action.label}” instead?`;
      return now.problem ?? "Press the new keys. Backspace removes them, Esc cancels.";
    };
    return (
      <Row
        label={props.action.label}
        note={
          <Show when={note()}>
            <span role="status" class={mine()?.problem ? "se-problem" : undefined}>
              {note()}
            </span>
          </Show>
        }
        also={`shortcut key ${combos().map(formatCombo).join(" ")}`}
      >
        <Show
          when={mine() && !mine()?.wants}
          fallback={
            <span class="se-keys">
              <For each={combos()} fallback={<span class="se-unset">Not set</span>}>
                {(combo) => <kbd>{formatCombo(combo)}</kbd>}
              </For>
            </span>
          }
        >
          <span class="se-keys">
            <kbd data-recording>Press keys</kbd>
          </span>
        </Show>
        <Show
          when={mine()}
          fallback={
            <>
              <Show when={Object.hasOwn(overrides(), props.action.id)}>
                <Button
                  kind="quiet"
                  data-size="small"
                  aria-label={`Reset the keys for ${props.action.label}`}
                  onClick={(e) => reset(props.action, e.currentTarget)}
                >
                  Reset
                </Button>
              </Show>
              <Button
                kind="quiet"
                data-change
                data-size="small"
                aria-label={`Change the keys for ${props.action.label}`}
                onClick={(e) => begin(props.action, e.currentTarget)}
              >
                Change
              </Button>
            </>
          }
        >
          <Show when={mine()?.wants}>
            {(wants) => (
              <Button
                data-take
                kind="primary"
                data-size="small"
                onClick={() => apply(props.action, wants())}
              >
                Use here
              </Button>
            )}
          </Show>
          <Button kind="quiet" data-size="small" data-change onClick={cancel}>
            Cancel
          </Button>
        </Show>
      </Row>
    );
  };

  return (
    <>
      <For each={newBuild() ? GROUPS : [...GROUPS, "Build" as const]}>
        {(group) => (
          <Group title={group}>
            <For each={KEY_ACTIONS.filter((a) => a.group === group)}>
              {(action) => <ActionRow action={action} />}
            </For>
          </Group>
        )}
      </For>
      <Show when={newBuild()}>
        <Group title="Build">
          <BuildSettingsRow
            label="Shortcuts in Build"
            note="While Build has the keyboard, its own shortcuts come first. They are set there."
            also="shortcut key keyboard keybindings"
            page="keybindings"
          />
        </Group>
      </Show>
      <Group title="Always the same">
        <For each={newBuild() ? FIXED : [SAVE_FILE, ...FIXED]}>
          {(fixed) => (
            <Row label={fixed.label} also={`shortcut key ${fixed.keys}`}>
              <span class="se-keys">
                <kbd>{fixed.keys}</kbd>
              </span>
            </Row>
          )}
        </For>
        <div class="se-actions" data-setting="reset all shortcuts keys default">
          <Button
            disabled={Object.keys(overrides()).length === 0}
            onClick={(e) => {
              // It has nothing left to reset then, and cannot keep the keyboard.
              const list = e.currentTarget.closest(".st-group");
              void saveSettings({ keys: {} });
              list?.querySelector<HTMLElement>("button[data-change]")?.focus();
            }}
          >
            Reset all shortcuts
          </Button>
        </div>
      </Group>
    </>
  );
}
