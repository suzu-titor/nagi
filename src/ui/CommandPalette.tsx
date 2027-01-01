import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { Icon, type IconName } from "./Icon";
import { comesBack, leave } from "./motion";
import { holdOverlay } from "./overlay";

export interface Command {
  id: string;
  label: string;
  group: string;
  icon?: IconName;
  detail?: string;
  keys?: string;
  run: () => void;
  /** What a right-click offers, once the list is closed. */
  menu?: (at: MouseEvent) => void;
}

const MOST = 40;

/** Every typed word must appear. Label starts rank above word starts, then the rest. */
export function filterCommands(commands: Command[], query: string): Command[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return commands.slice(0, MOST);
  const ranked: { command: Command; score: number }[] = [];
  for (const command of commands) {
    const label = command.label.toLowerCase();
    const all = `${label} ${command.detail?.toLowerCase() ?? ""} ${command.group.toLowerCase()}`;
    if (!words.every((w) => all.includes(w))) continue;
    const first = words[0] as string;
    const score = label.startsWith(first) ? 0 : label.includes(` ${first}`) ? 1 : 2;
    ranked.push({ command, score });
  }
  return ranked
    .sort((a, b) => a.score - b.score)
    .slice(0, MOST)
    .map((r) => r.command);
}

interface PaletteProps {
  commands: Command[];
  /** Names the list when it is not every command. */
  label?: string;
  /** Offered last for whatever was typed, such as a web search. */
  fallback?: (query: string) => Command;
  onClose: () => void;
}

function Surface(props: PaletteProps) {
  holdOverlay({ modal: true });
  const id = createUniqueId();
  const [query, setQuery] = createSignal("");
  const [at, setAt] = createSignal(0);
  let root!: HTMLDialogElement;
  let list!: HTMLDivElement;
  const back = document.activeElement as HTMLElement | null;

  const found = createMemo(() => {
    const text = query().trim();
    const matches = filterCommands(props.commands, text);
    // Keep groups together, in the order their best match appears.
    const groups = [...new Set(matches.map((c) => c.group))];
    const sorted = groups.flatMap((g) => matches.filter((c) => c.group === g));
    return text && props.fallback ? [...sorted, props.fallback(text)] : sorted;
  });
  const close = () => {
    props.onClose();
    back?.focus?.({ preventScroll: true });
  };
  const run = (command: Command | undefined) => {
    if (!command) return;
    close();
    command.run();
  };

  onCleanup(() => leave(root, { opacity: 0, translate: "0 -4px" }, { overlay: true }));
  onMount(() => {
    comesBack(root);
    root.showModal();
    root.querySelector("input")?.focus();
  });
  createEffect(() => {
    at();
    list.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  });

  const key = (e: KeyboardEvent) => {
    const n = found().length;
    if (e.key === "ArrowDown") setAt((i) => (i + 1) % Math.max(1, n));
    else if (e.key === "ArrowUp") setAt((i) => (i - 1 + n) % Math.max(1, n));
    else if (e.key === "Enter" && !e.isComposing) run(found()[at()]);
    else return;
    e.preventDefault();
  };

  return (
    <dialog
      ref={root}
      class="ui-palette"
      aria-label={props.label ?? "Commands"}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onPointerDown={(e) => e.target === root && close()}
    >
      <div class="ui-palette-body">
        <label class="ui-palette-field">
          <Icon name="search" />
          <input
            type="text"
            role="combobox"
            aria-label={props.label ?? "Search commands, tabs and projects"}
            aria-expanded="true"
            aria-controls={id}
            aria-activedescendant={found().length ? `${id}-${at()}` : undefined}
            placeholder={props.label ?? "Search commands, tabs and projects"}
            spellcheck={false}
            autocomplete="off"
            onInput={(e) => {
              setQuery(e.currentTarget.value);
              setAt(0);
            }}
            onKeyDown={key}
          />
        </label>
        <div ref={list} id={id} class="ui-palette-list" role="listbox" aria-label="Results">
          <For
            each={found()}
            fallback={<p class="ui-palette-empty">Nothing matches. Try fewer letters.</p>}
          >
            {(command, i) => (
              <>
                <Show when={command.group !== found()[i() - 1]?.group}>
                  <div class="ui-menu-heading">{command.group}</div>
                </Show>
                {/* biome-ignore lint/a11y/useKeyWithClickEvents: the input owns the keyboard */}
                <div
                  id={`${id}-${i()}`}
                  class="ui-palette-row"
                  role="option"
                  tabIndex={-1}
                  aria-selected={i() === at()}
                  onPointerMove={() => setAt(i())}
                  onClick={() => run(command)}
                  onContextMenu={(e) => {
                    if (!command.menu) return;
                    e.preventDefault();
                    close();
                    command.menu(e);
                  }}
                >
                  <Icon name={command.icon ?? "right"} />
                  <span class="ui-palette-label">{command.label}</span>
                  <Show when={command.detail}>
                    <span class="ui-palette-detail">{command.detail}</span>
                  </Show>
                  <Show when={command.keys}>
                    <span class="ui-menu-hint">{command.keys}</span>
                  </Show>
                </div>
              </>
            )}
          </For>
        </div>
      </div>
    </dialog>
  );
}

export function CommandPalette(props: PaletteProps & { open: boolean }) {
  return (
    <Show when={props.open}>
      <Surface {...props} />
    </Show>
  );
}
