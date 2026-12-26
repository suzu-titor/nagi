/** Changes to the properties of a notebook, and to what its pages have for them. */
import { createSignal } from "solid-js";
import { unwrap } from "solid-js/store";
import type { Choice, Field, Notebook, PropValue } from "../../../lib/contracts";
import { call } from "../../../lib/ipc";
import { type MenuItem, showToast } from "../../../ui";
import { cards, cardsSoon, setCards } from "../cards";
import { freshId, setFields, setProp } from "../linked";
import { notebooks, tell } from "../pages";
import { convert, nextColor, read, sameValue, withOptionsFrom } from "./values";

/** The property that is being made or changed, and the one that is about to be deleted. */
export const [editingField, setEditingField] = createSignal<{
  book: Notebook;
  /** Null for a new one. */
  field: Field | null;
} | null>(null);
export const [deletingField, setDeletingField] = createSignal<{
  book: Notebook;
  field: Field;
} | null>(null);

/** What the notebook has now, which may be newer than what a dialog was opened with. */
const fieldsOf = (book: Notebook): Field[] =>
  structuredClone(unwrap(notebooks.find((b) => b.id === book.id) ?? book).fields);

export async function setValue(
  workspaceId: string,
  id: string,
  fieldId: string,
  value: PropValue | null,
): Promise<void> {
  await setProp({ id }, fieldId, value);
  // A list that was on its way may have left before this value was saved.
  cardsSoon(workspaceId);
}

const rawsOf = (book: Notebook, field: Field) =>
  unwrap(cards).flatMap((c) => {
    const raw = c.notebookId === book.id ? c.props[field.id] : undefined;
    return raw === undefined ? [] : [{ id: c.id, raw }];
  });

/** How many pages have a value for a property. */
export const pagesWith = (book: Notebook, field: Field) =>
  rawsOf(book, field).filter(({ raw }) => read(field, raw) !== undefined).length;

const prepared = (book: Notebook, before: Field, next: Field) => {
  const raws = rawsOf(book, before).map((r) => r.raw);
  return withOptionsFrom(next, before, raws, freshId);
};

/** How many pages would lose something if the property was changed like this. */
export function losses(book: Notebook, before: Field, next: Field): number {
  const ready = prepared(book, before, next);
  const size = (v: PropValue | undefined) =>
    Array.isArray(v) ? v.length : v === undefined ? 0 : 1;
  return rawsOf(book, before).filter(({ raw }) => {
    const old = read(before, raw);
    const now = convert(before, ready, raw);
    const several = Array.isArray(old) && ready.kind !== "text";
    return several ? size(now) < old.length : size(old) > 0 && now === undefined;
  }).length;
}

/** Saves a new property, or a changed one together with the values that still fit. */
export async function saveField(
  book: Notebook,
  before: Field | null,
  draft: Field,
): Promise<boolean> {
  const fields = fieldsOf(book);
  const changed = before !== null && before.kind !== draft.kind;
  const next = changed ? prepared(book, before, draft) : draft;
  const at = fields.findIndex((f) => f.id === draft.id);
  if (at < 0) fields.push(next);
  else fields[at] = next;
  if (!(await setFields(book, fields))) return false;
  if (changed) await convertValues(book, before, next);
  return true;
}

async function convertValues(book: Notebook, before: Field, next: Field): Promise<void> {
  const { workspaceId } = book;
  let failed: unknown = null;
  for (const { id, raw } of rawsOf(book, before)) {
    const value = convert(before, next, raw);
    if (sameValue(raw, value)) continue;
    try {
      const args = { workspaceId, id, fieldId: next.id, value: value ?? null };
      const props = await call("note_set_prop", args);
      setCards(
        (c) => c.id === id,
        "props",
        (old) => props ?? old,
      );
    } catch (cause) {
      failed = cause;
    }
  }
  if (failed) tell(failed, "Some values could not be changed.");
  cardsSoon(workspaceId);
}

export async function moveField(book: Notebook, id: string, by: number): Promise<void> {
  const fields = fieldsOf(book);
  const from = fields.findIndex((f) => f.id === id);
  const [field] = fields.splice(from, 1);
  if (from < 0 || !field) return;
  fields.splice(from + by, 0, field);
  await setFields(book, fields);
}

/** The values stay with their pages, so Undo has everything back. */
export async function deleteField(book: Notebook, field: Field): Promise<void> {
  const fields = fieldsOf(book);
  const at = fields.findIndex((f) => f.id === field.id);
  const [gone] = fields.splice(at, 1);
  if (at < 0 || !gone || !(await setFields(book, fields))) return;
  showToast(`Deleted “${gone.name}”`, {
    action: {
      label: "Undo",
      run: () => {
        const now = fieldsOf(book);
        if (now.some((f) => f.id === gone.id)) return;
        now.splice(at, 0, gone);
        void setFields(book, now);
      },
    },
  });
}

export async function addOption(
  book: Notebook,
  fieldId: string,
  name: string,
): Promise<Choice | null> {
  const fields = fieldsOf(book);
  const field = fields.find((f) => f.id === fieldId);
  if (!field) return null;
  const option: Choice = { id: freshId(), name: name.trim(), color: nextColor(field.options) };
  field.options.push(option);
  return (await setFields(book, fields)) ? option : null;
}

/** What can be done with a property. In a table it stands in a row, on a page in a column. */
export function fieldMenu(book: Notebook, field: Field, across: boolean): MenuItem[] {
  const at = book.fields.findIndex((f) => f.id === field.id);
  const move = (by: number) => void moveField(book, field.id, by);
  return [
    { label: "Edit property…", icon: "edit", onSelect: () => setEditingField({ book, field }) },
    {
      label: across ? "Move left" : "Move up",
      disabled: at <= 0,
      onSelect: () => move(-1),
    },
    {
      label: across ? "Move right" : "Move down",
      disabled: at >= book.fields.length - 1,
      onSelect: () => move(1),
    },
    "separator",
    {
      label: "Delete property…",
      icon: "trash",
      danger: true,
      onSelect: () => setDeletingField({ book, field }),
    },
  ];
}
