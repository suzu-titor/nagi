import { createEffect, createMemo, createSignal, For, type JSX, on, onMount, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import { Icon, type IconName, Popover } from "../../ui";
import { others } from "../siblings/pick";
import { inWords } from "./message";
import { PermissionPicker } from "./PermissionPicker";
import {
  branches,
  branchNow,
  chooseBase,
  choosePlace,
  loadBranches,
  PLACES,
  placeNow,
  placeWords,
  switchBranch,
} from "./place";
import { rowKeys } from "./rows-keys";

/** Where the first build works, on which branch, and what it may do. Under a new message. */
export function PlaceStrip(props: { onDone: () => void }) {
  createEffect(
    on(
      () => workspace()?.id,
      () => void loadBranches(),
    ),
  );
  const place = placeNow;
  const words = () => placeWords(place().kind);
  const branch = () => {
    const now = place();
    if (now.kind === "worktree") return `From ${now.base ?? branchNow() ?? "the project"}`;
    return branchNow() ?? "No branch";
  };
  return (
    <div class="bc-strip">
      <Opens
        icon={words()?.icon ?? "folder"}
        name={others().length ? "A new worktree each" : (words()?.label ?? "")}
        label="Where it works"
        shortcut="place"
        onDone={props.onDone}
      >
        {(close) => <PlaceSheet onDone={close} />}
      </Opens>
      <span class="bc-gap" />
      <Show when={branches().length > 0}>
        <Opens
          icon="branch"
          name={branch()}
          label={place().kind === "worktree" ? "Branch to start from" : "Branch"}
          shortcut="branch"
          end
          onDone={props.onDone}
        >
          {(close) => <BranchSheet onDone={close} />}
        </Opens>
      </Show>
      <PermissionPicker onDone={props.onDone} />
    </div>
  );
}

function Opens(props: {
  icon: IconName;
  name: string;
  label: string;
  shortcut: string;
  end?: boolean;
  onDone: () => void;
  children: (close: () => void) => JSX.Element;
}) {
  let button!: HTMLButtonElement;
  const [open, setOpen] = createSignal(false);
  const close = () => {
    setOpen(false);
    props.onDone();
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        class="cv-provider"
        data-shortcut={props.shortcut}
        aria-haspopup="dialog"
        aria-expanded={open()}
        aria-label={`${props.label}: ${props.name}`}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name={props.icon} size={14} />
        <span>{props.name}</span>
      </button>
      <Show when={open()}>
        <Popover
          anchor={button}
          align={props.end ? "end" : "start"}
          label={props.label}
          size="small"
          onClose={close}
        >
          {props.children(close)}
        </Popover>
      </Show>
    </>
  );
}

function PlaceSheet(props: { onDone: () => void }) {
  let root!: HTMLDivElement;
  onMount(() =>
    queueMicrotask(() => root.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus()),
  );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hears the arrow keys for what is inside
    <div ref={root} class="bc-sheet" onKeyDown={rowKeys}>
      <For each={PLACES}>
        {(p) => {
          const why = () => {
            if (p.value === "worktree") {
              return branches().length ? null : "This project does not use Git.";
            }
            return others().length ? "Several models need a folder each." : null;
          };
          return (
            <button
              type="button"
              class="bc-choice"
              data-row=""
              disabled={why() !== null}
              aria-pressed={placeNow().kind === p.value}
              onClick={() => {
                choosePlace(p.value);
                props.onDone();
              }}
            >
              <Icon name={p.icon} />
              <span>
                {p.label}
                <small>{why() ?? p.says}</small>
              </span>
              <Show when={placeNow().kind === p.value}>
                <Icon name="check" size={14} />
              </Show>
            </button>
          );
        }}
      </For>
    </div>
  );
}

/** Switches the project's branch, or chooses what a new worktree starts from. */
function BranchSheet(props: { onDone: () => void }) {
  let search!: HTMLInputElement;
  onMount(() => queueMicrotask(() => search.focus()));
  const [query, setQuery] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [problem, setProblem] = createSignal<string | null>(null);
  const base = () => {
    const now = placeNow();
    return now.kind === "worktree" ? { of: now.base } : null;
  };
  const chosen = () => base()?.of ?? branchNow();
  const words = () => query().trim();
  const shown = createMemo(() =>
    branches().filter((b) => b.name.toLowerCase().includes(words().toLowerCase())),
  );
  const isNew = () => !base() && words() !== "" && !branches().some((b) => b.name === words());
  const pick = async (name: string, create = false) => {
    if (base()) {
      chooseBase(name);
      return props.onDone();
    }
    if (busy()) return;
    if (name === branchNow()) return props.onDone();
    setBusy(true);
    setProblem(null);
    try {
      await switchBranch(name, create);
      props.onDone();
    } catch (e) {
      setProblem(inWords(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hears the arrow keys for what is inside
    <div class="bc-sheet" onKeyDown={rowKeys}>
      <label class="bc-find">
        <Icon name="search" size={14} />
        <input
          ref={search}
          aria-label={base() ? "Find a branch" : "Find or create a branch"}
          placeholder={base() ? "Find a branch" : "Find or create a branch"}
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.isComposing) return;
            e.preventDefault();
            const first = shown().find((b) => base() || !b.usedIn);
            if (first) void pick(first.name);
            else if (isNew()) void pick(words(), true);
          }}
        />
      </label>
      <Show when={problem()}>{(text) => <p role="alert">{text()}</p>}</Show>
      <div class="bc-branches">
        <For each={shown()}>
          {(b) => {
            // A branch can only be open in one folder. Starting from it is always possible.
            const elsewhere = () => !base() && !b.current && b.usedIn !== null;
            return (
              <button
                type="button"
                class="bc-choice"
                data-row=""
                disabled={busy() || elsewhere()}
                aria-pressed={chosen() === b.name}
                onClick={() => void pick(b.name)}
              >
                <span>
                  {b.name}
                  <Show when={elsewhere() || b.remote}>
                    <small>{elsewhere() ? "Open in another folder" : "On the server"}</small>
                  </Show>
                </span>
                <Show when={chosen() === b.name}>
                  <Icon name="check" size={14} />
                </Show>
              </button>
            );
          }}
        </For>
        <Show when={isNew()}>
          <button
            type="button"
            class="bc-choice"
            data-row=""
            disabled={busy()}
            onClick={() => void pick(words(), true)}
          >
            <Icon name="plus" />
            <span>Create {words()}</span>
          </button>
        </Show>
        <Show when={shown().length === 0 && !isNew()}>
          <p class="bc-none">No branch has that name.</p>
        </Show>
      </div>
    </div>
  );
}
