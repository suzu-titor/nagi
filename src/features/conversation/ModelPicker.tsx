import { createMemo, createSignal, For, onMount, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import type { AgentProvider } from "../../lib/contracts";
import { Icon, IconButton, Popover, showToast } from "../../ui";
import { forget, gets, MOST, mayShare, others, toggle } from "../siblings/pick";
import { nameOf } from "../siblings/start";
import { choosesPermission, PermissionChoice } from "./PermissionPicker";
import { ProviderMark } from "./ProviderMark";
import { branches, choosePlace } from "./place";
import { saveAi } from "./read";
import { rowKeys } from "./rows-keys";
import {
  choose,
  chosenEffort,
  chosenModel,
  chosenProvider,
  draft,
  effortsOf,
  fullName,
  modelName,
  providers,
  whyNot,
} from "./state";
import { EFFORT } from "./words";

const FAVOURITES = "favourites";

interface Row {
  key: string;
  provider: AgentProvider;
  model: string | null;
  name: string;
}
const rowsOf = (p: AgentProvider): Row[] => [
  { key: p.id, provider: p, model: null, name: "Its own default model" },
  ...p.models.map((m) => ({ key: `${p.id}/${m.id}`, provider: p, model: m.id, name: m.name })),
];

/** The provider and model that answer, how hard they think and what they may do, in one sheet. */
export function ModelPicker(props: { onDone: () => void }) {
  let button!: HTMLButtonElement;
  const [open, setOpen] = createSignal(false);
  const using = chosenProvider;
  const name = () => {
    const p = using();
    if (!p) return providers() ? "Choose who builds" : "Checking…";
    return modelName(p.id, chosenModel()) ?? p.name;
  };
  const said = () => {
    const [p, effort] = [using(), chosenEffort()];
    const who = p ? fullName(p, chosenModel()) : name();
    const all = others().map((o) => nameOf(o));
    return [effort ? `${who}, ${EFFORT(effort)} effort` : who, ...all].join(" and ");
  };
  const close = () => {
    setOpen(false);
    props.onDone();
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        class="bc-tool bc-model"
        data-shortcut="model"
        aria-haspopup="dialog"
        aria-expanded={open()}
        aria-label={`Model: ${said()}`}
        data-waiting={providers() ? undefined : ""}
        disabled={!providers()}
        onClick={() => setOpen((v) => !v)}
      >
        <Show when={using()}>{(p) => <ProviderMark id={p().id} />}</Show>
        <strong>{name()}</strong>
        <Show
          when={others().length === 0}
          fallback={<span class="bc-more">and {others().length} more</span>}
        >
          <Show when={chosenEffort()}>{(effort) => <span>{EFFORT(effort())}</span>}</Show>
        </Show>
      </button>
      <Show when={open()}>
        <Popover anchor={button} align="end" label="Model" onClose={close}>
          <Sheet onDone={close} />
        </Popover>
      </Show>
    </>
  );
}

function Sheet(props: { onDone: () => void }) {
  let search!: HTMLInputElement;
  onMount(() => queueMicrotask(() => search.focus()));
  const favourites = () => settings()?.ai?.favourites ?? [];
  const [shown, setShown] = createSignal<string>(chosenProvider()?.id ?? FAVOURITES);
  const [query, setQuery] = createSignal("");
  const all = createMemo(() => (providers() ?? []).flatMap(rowsOf));
  const words = () => query().trim().toLowerCase();
  const provider = () => providers()?.find((p) => p.id === shown());
  const why = () => {
    const p = words() ? undefined : provider();
    return p ? whyNot(p, draft().mode) : null;
  };
  const rows = createMemo(() => {
    const usable = all().filter((r) => whyNot(r.provider, draft().mode) === null);
    if (words()) {
      return usable.filter((r) => `${r.provider.name} ${r.name}`.toLowerCase().includes(words()));
    }
    return usable.filter((r) =>
      shown() === FAVOURITES ? favourites().includes(r.key) : r.provider.id === shown(),
    );
  });
  const who = (r: Row) => ({ provider: r.provider.id, model: r.model, effort: null });
  const chosen = (r: Row) => gets(who(r));
  const take = (r: Row) => {
    forget();
    choose({ provider: r.provider.id, model: r.model });
  };
  /** The same message for one more model, or for one less. */
  const add = (r: Row) => {
    if (!branches().length) {
      showToast("Several models need a folder each, and this project does not use Git yet.");
    } else if (!toggle(who(r))) {
      showToast(`${MOST} models can work on the same task at once.`);
    } else if (others().length && draft().place?.kind !== "worktree") choosePlace("worktree");
  };
  const star = (r: Row) => {
    const now = favourites();
    const next = now.includes(r.key) ? now.filter((k) => k !== r.key) : [...now, r.key];
    void saveAi({ favourites: next });
  };
  const efforts = () => effortsOf(chosenProvider(), chosenModel());
  const show = (id: string) => {
    setQuery("");
    setShown(id);
    search.focus();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hears the arrow keys for what is inside
    <div class="bc-models" data-efforts={efforts().length ? "" : undefined} onKeyDown={rowKeys}>
      <fieldset class="bc-who" aria-label="Assistants">
        <button
          type="button"
          aria-label="Favourites"
          title="Favourites"
          aria-pressed={!words() && shown() === FAVOURITES}
          onClick={() => show(FAVOURITES)}
        >
          <Icon name="star" />
        </button>
        <For each={providers()}>
          {(p) => (
            <button
              type="button"
              aria-label={p.name}
              title={p.name}
              data-off={whyNot(p, draft().mode) ? "" : undefined}
              aria-pressed={!words() && shown() === p.id}
              onClick={() => show(p.id)}
            >
              <ProviderMark id={p.id} />
            </button>
          )}
        </For>
      </fieldset>
      <div class="bc-list">
        <label class="bc-find">
          <Icon name="search" size={14} />
          <input
            ref={search}
            aria-label="Find a model"
            placeholder="Find a model"
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              const first = rows()[0];
              if (e.key !== "Enter" || e.isComposing) return;
              e.preventDefault();
              if (e.shiftKey && first && mayShare()) return add(first);
              if (words() && first) take(first);
              props.onDone();
            }}
          />
        </label>
        <Show when={why()}>{(reason) => <p class="bc-none">{reason()}</p>}</Show>
        <Show when={!why() && rows().length === 0}>
          <p class="bc-none">
            {words() ? "No model has that name." : "Press the star beside a model to keep it here."}
          </p>
        </Show>
        <For each={rows()}>
          {(r) => (
            <div class="bc-row" data-chosen={chosen(r) ? "" : undefined}>
              <button
                type="button"
                data-row=""
                aria-pressed={chosen(r)}
                onClick={(e) => {
                  if (e.shiftKey && mayShare()) return add(r);
                  take(r);
                  // With the keyboard it is one choice. With the mouse the effort may follow.
                  if (e.detail === 0) props.onDone();
                }}
              >
                <ProviderMark id={r.provider.id} />
                <span>
                  {shown() === FAVOURITES && r.model === null && !words()
                    ? `${r.provider.name}, its own default`
                    : r.name}
                </span>
                <Show when={chosen(r)}>
                  <Icon name="check" size={14} />
                </Show>
              </button>
              <Show
                when={mayShare() && branches().length > 0 && !(chosen(r) && others().length === 0)}
              >
                <IconButton
                  icon={chosen(r) ? "minus" : "plus"}
                  size={14}
                  label={chosen(r) ? `Leave ${r.name} out` : `Also give it to ${r.name}`}
                  onClick={() => add(r)}
                />
              </Show>
              <IconButton
                icon="star"
                size={14}
                label={
                  favourites().includes(r.key)
                    ? `Take ${r.name} out of the favourites`
                    : `Keep ${r.name} in the favourites`
                }
                aria-pressed={favourites().includes(r.key)}
                onClick={() => star(r)}
              />
            </div>
          )}
        </For>
        <Show when={mayShare() && branches().length > 0 && rows().length > 1}>
          <p class="bc-none bc-tip">Shift+click gives this message to several models.</p>
        </Show>
      </div>
      <Show when={efforts().length > 0}>
        <fieldset class="bc-efforts" aria-label="Effort">
          <p>
            Effort{" "}
            <small>{modelName(chosenProvider()?.id ?? "claude", chosenModel()) ?? "Default"}</small>
          </p>
          <div>
            <For each={[null, ...efforts()]}>
              {(one) => (
                <button
                  type="button"
                  data-row=""
                  aria-pressed={chosenEffort() === one}
                  onClick={(e) => {
                    choose({ effort: one });
                    if (e.detail === 0) props.onDone();
                  }}
                >
                  {EFFORT(one)}
                  <Show when={chosenEffort() === one}>
                    <Icon name="check" size={14} />
                  </Show>
                </button>
              )}
            </For>
          </div>
        </fieldset>
      </Show>
      <Show when={choosesPermission()}>
        <div class="bc-may">
          <PermissionChoice brief />
        </div>
      </Show>
    </div>
  );
}
