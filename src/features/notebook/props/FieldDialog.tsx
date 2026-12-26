import { createMemo, createSignal, createUniqueId, For, on, onCleanup, Show } from "solid-js";
import { createStore, unwrap } from "solid-js/store";
import type { Choice, Field, FieldKind, Notebook } from "../../../lib/contracts";
import { Button, Dialog, Icon, IconButton } from "../../../ui";
import { COLOURS } from "../library/choices";
import { freshId } from "../linked";
import {
  deleteField,
  deletingField,
  editingField,
  losses,
  pagesWith,
  saveField,
  setDeletingField,
  setEditingField,
} from "./fields";
import { hasOptions, KINDS, LONGEST_NAME, MOST_OPTIONS, nextColor } from "./values";

const pagesInWords = (n: number) => (n === 1 ? "1 page" : `${n} pages`);

function FieldForm(props: { book: Notebook; field: Field | null }) {
  const form = createUniqueId();
  const before = props.field && structuredClone(unwrap(props.field));
  const [draft, setDraft] = createStore<Field>(
    before
      ? structuredClone(before)
      : { id: freshId(), name: "", kind: "text", options: [] as Choice[] },
  );
  const [painting, setPainting] = createSignal<string | null>(null);
  const [problem, setProblem] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  let list!: HTMLUListElement;
  const close = () => setEditingField(null);
  const names = () => [...list.querySelectorAll<HTMLInputElement>(".pp-option-name")];

  /** Rows without a name that were never saved are not options yet. */
  const cleaned = (): Field => {
    const saved = new Set(before?.options.map((o) => o.id));
    const { options, ...rest } = structuredClone(unwrap(draft));
    return {
      ...rest,
      name: rest.name.trim(),
      options: options
        .map((o) => ({ ...o, name: o.name.trim() }))
        .filter((o) => o.name || saved.has(o.id)),
    };
  };
  const wrongWith = (field: Field): string => {
    if (!field.name) return "Give the property a name.";
    const taken = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    if (props.book.fields.some((f) => f.id !== field.id && taken(f.name, field.name))) {
      return `This notebook already has a property called “${field.name}”.`;
    }
    if (field.options.some((o) => !o.name)) return "Give every option a name, or remove it.";
    const twice = field.options.find((o, i) =>
      field.options.some((other, j) => j < i && taken(o.name, other.name)),
    );
    return twice ? `Two options are called “${twice.name}”.` : "";
  };
  const save = async () => {
    const field = cleaned();
    setProblem(wrongWith(field));
    if (problem() || saving()) return;
    setSaving(true);
    const kept = await saveField(props.book, before, field);
    setSaving(false);
    if (kept) close();
  };
  const lost = createMemo(
    on([() => draft.kind, () => draft.options.length], () =>
      before ? losses(props.book, before, cleaned()) : 0,
    ),
  );

  const addRow = () => {
    if (draft.options.length >= MOST_OPTIONS) return;
    const made: Choice = { id: freshId(), name: "", color: nextColor(draft.options) };
    setDraft("options", draft.options.length, made);
    names().at(-1)?.focus();
  };
  const moveRow = (id: string, by: number) => {
    const all = [...unwrap(draft).options];
    const from = all.findIndex((o) => o.id === id);
    const [option] = all.splice(from, 1);
    if (!option || from + by < 0 || from + by > all.length) return;
    all.splice(from + by, 0, option);
    const focused = document.activeElement as HTMLElement | null;
    setDraft("options", all);
    focused?.focus();
  };
  const removeRow = (at: number) => {
    setDraft(
      "options",
      draft.options.filter((_, i) => i !== at),
    );
    (names()[Math.min(at, draft.options.length - 1)] ?? adder)?.focus();
  };
  let adder: HTMLButtonElement | undefined;

  return (
    <Dialog
      open
      title={before ? "Edit property" : "New property"}
      onClose={close}
      footer={
        <>
          <Show when={props.field}>
            {(field) => (
              <Button
                kind="danger"
                class="pp-delete"
                onClick={() => {
                  close();
                  setDeletingField({ book: props.book, field: field() });
                }}
              >
                Delete…
              </Button>
            )}
          </Show>
          <Button kind="quiet" onClick={close}>
            Cancel
          </Button>
          <Button kind="primary" type="submit" form={form} disabled={saving()}>
            {before ? "Save" : "Add property"}
          </Button>
        </>
      }
    >
      <form
        id={form}
        class="pp-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label>
          Name
          <input
            autofocus
            maxLength={LONGEST_NAME}
            value={draft.name}
            onInput={(e) => setDraft("name", e.currentTarget.value)}
          />
        </label>
        <label>
          Kind
          <select
            class="ui-select"
            value={draft.kind}
            onChange={(e) => setDraft("kind", e.currentTarget.value as FieldKind)}
          >
            <For each={KINDS}>
              {(kind) => (
                <option value={kind.value} selected={kind.value === draft.kind}>
                  {kind.label}
                </option>
              )}
            </For>
          </select>
        </label>
        <Show when={hasOptions(draft.kind)}>
          <fieldset>
            <legend>Options</legend>
            <ul ref={list}>
              <For each={draft.options}>
                {(option, at) => (
                  <li>
                    <div class="pp-option-row">
                      <button
                        type="button"
                        class="pp-dye"
                        data-color={option.color}
                        aria-label={`Colour of ${option.name || "the new option"}`}
                        aria-expanded={painting() === option.id}
                        onClick={() => setPainting(painting() === option.id ? null : option.id)}
                      />
                      <input
                        class="pp-option-name"
                        aria-label={`Option ${at() + 1}`}
                        placeholder="Name"
                        maxLength={LONGEST_NAME}
                        value={option.name}
                        onInput={(e) => setDraft("options", at(), "name", e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if (e.isComposing) return;
                          if (e.key === "Enter") {
                            e.preventDefault();
                            const next = names()[at() + 1];
                            if (next) next.focus();
                            else if (option.name.trim()) addRow();
                          } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
                            e.preventDefault();
                            moveRow(option.id, e.key === "ArrowUp" ? -1 : 1);
                          }
                        }}
                      />
                      <IconButton
                        icon="up"
                        size={14}
                        label={`Move ${option.name || "option"} up`}
                        disabled={at() === 0}
                        onClick={() => moveRow(option.id, -1)}
                      />
                      <IconButton
                        icon="down"
                        size={14}
                        label={`Move ${option.name || "option"} down`}
                        disabled={at() === draft.options.length - 1}
                        onClick={() => moveRow(option.id, 1)}
                      />
                      <IconButton
                        icon="close"
                        size={14}
                        label={`Remove ${option.name || "option"}`}
                        onClick={() => removeRow(at())}
                      />
                    </div>
                    <Show when={painting() === option.id}>
                      <div class="pp-dyes" role="radiogroup" aria-label="Colour">
                        <For each={COLOURS}>
                          {(colour) => (
                            <label class="pp-dye" data-color={colour.value} title={colour.name}>
                              <input
                                type="radio"
                                class="ui-hidden"
                                name={`${form}-${option.id}`}
                                aria-label={colour.name}
                                checked={option.color === colour.value}
                                onChange={() => setDraft("options", at(), "color", colour.value)}
                              />
                            </label>
                          )}
                        </For>
                      </div>
                    </Show>
                  </li>
                )}
              </For>
            </ul>
            <button
              ref={adder}
              type="button"
              class="pp-add"
              disabled={draft.options.length >= MOST_OPTIONS}
              onClick={addRow}
            >
              <Icon name="plus" size={14} />
              {draft.options.length >= MOST_OPTIONS ? "60 options is the most" : "Add option"}
            </button>
          </fieldset>
        </Show>
        <Show when={lost()}>
          {(n) => (
            <p class="pp-lost" role="status">
              {pagesInWords(n())} will lose a value that does not fit any more.
            </p>
          )}
        </Show>
        <Show when={problem()}>
          <p class="pp-wrong" role="alert">
            {problem()}
          </p>
        </Show>
      </form>
    </Dialog>
  );
}

/** The dialogs about properties, for whichever view of the notebook is open. */
export function FieldDialogs() {
  // Leaving the view leaves the question, or it would be there again on the way back.
  onCleanup(() => {
    setEditingField(null);
    setDeletingField(null);
  });
  return (
    <>
      <Show when={editingField()} keyed>
        {(asked) => <FieldForm book={asked.book} field={asked.field} />}
      </Show>
      <Show when={deletingField()} keyed>
        {({ book, field }) => (
          <Dialog
            open
            title="Delete this property?"
            onClose={() => setDeletingField(null)}
            footer={
              <>
                <Button kind="quiet" autofocus onClick={() => setDeletingField(null)}>
                  Keep it
                </Button>
                <Button
                  kind="danger"
                  onClick={() => {
                    setDeletingField(null);
                    void deleteField(book, field);
                  }}
                >
                  Delete property
                </Button>
              </>
            }
          >
            <p>
              “{field.name}” will be gone from every page of this notebook
              {pagesWith(book, field)
                ? `, with the values of ${pagesInWords(pagesWith(book, field))}`
                : ""}
              . You can undo it for a few seconds.
            </p>
          </Dialog>
        )}
      </Show>
    </>
  );
}
