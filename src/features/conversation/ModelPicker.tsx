import { createMemo, createSignal, For, onMount, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import type { AgentProvider } from "../../lib/contracts";
import { Icon, IconButton, Popover } from "../../ui";
import { calledIn, defaultOf, itsDefault } from "../providers/names";
import { choosesPermission, PermissionChoice } from "./PermissionPicker";
import { ProviderMark } from "./ProviderMark";
import { saveAi } from "./read";
import { rowKeys } from "./rows-keys";
import {
  choose,
  chosenEffort,
  chosenFast,
  chosenModel,
  chosenProvider,
  draft,
  effortsOf,
  fastOf,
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
  { key: p.id, provider: p, model: null, name: itsDefault(p) },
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
    return modelName(p.id, chosenModel()) ?? p.ownModel ?? calledIn(p, draft().mode);
  };
  const said = () => {
    const [p, effort] = [using(), chosenEffort()];
    const who = p ? fullName(p, chosenModel(), draft().mode) : name();
    const how = effort ? `${who}, ${EFFORT(effort)} effort` : who;
    return chosenFast() ? `${how}, fast` : how;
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
        <Show when={chosenEffort()}>{(effort) => <span>{EFFORT(effort())}</span>}</Show>
        <Show when={chosenFast()}>
          <span>Fast</span>
        </Show>
      </button>
      <Show when={open()}>
        <Popover anchor={button} align="end" prefer="above" label="Model" onClose={close}>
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
      return usable.filter((r) =>
        `${calledIn(r.provider, draft().mode)} ${r.name}`.toLowerCase().includes(words()),
      );
    }
    return usable.filter((r) =>
      shown() === FAVOURITES ? favourites().includes(r.key) : r.provider.id === shown(),
    );
  });
  const chosen = (r: Row) => chosenProvider()?.id === r.provider.id && chosenModel() === r.model;
  const take = (r: Row) => choose({ provider: r.provider.id, model: r.model });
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
              aria-label={calledIn(p, draft().mode)}
              title={calledIn(p, draft().mode)}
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
                  take(r);
                  // With the keyboard it is one choice. With the mouse the effort may follow.
                  if (e.detail === 0) props.onDone();
                }}
              >
                <ProviderMark id={r.provider.id} />
                <span>
                  {r.model === null && (shown() === FAVOURITES || words())
                    ? defaultOf(r.provider, draft().mode)
                    : r.name}
                </span>
                <Show when={chosen(r)}>
                  <Icon name="check" size={14} />
                </Show>
              </button>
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
      </div>
      <Show when={efforts().length > 0}>
        <fieldset class="bc-efforts" aria-label="Effort">
          <p>
            Effort{" "}
            <small>
              {modelName(chosenProvider()?.id ?? "claude", chosenModel()) ??
                chosenProvider()?.ownModel ??
                "Default"}
            </small>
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
      <Show when={chosenFast() !== null}>
        <label class="bc-may bc-fast">
          <span>
            Fast
            <small>{fastOf(chosenProvider(), chosenModel())?.note}</small>
          </span>
          <input
            class="ui-switch"
            type="checkbox"
            role="switch"
            checked={chosenFast() === true}
            aria-checked={chosenFast() === true}
            onChange={(e) => choose({ fast: e.currentTarget.checked })}
          />
        </label>
      </Show>
      <Show when={choosesPermission()}>
        <div class="bc-may">
          <PermissionChoice brief />
        </div>
      </Show>
    </div>
  );
}
