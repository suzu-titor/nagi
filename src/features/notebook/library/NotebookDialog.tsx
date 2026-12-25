import { createSignal, createUniqueId } from "solid-js";
import { createStore } from "solid-js/store";
import type { Notebook } from "../../../lib/contracts";
import { Button, Dialog } from "../../../ui";
import type { Cover as CoverChoice } from "../pages";
import { Cover } from "./Cover";
import { CoverFields, type CoverLook, changedCover, lookOf } from "./CoverFields";
import { freshCover } from "./choices";

/** Makes a notebook, or changes the title and cover of one. The cover shows as it is chosen. */
export function NotebookDialog(props: {
  /** Absent for a new notebook. */
  book?: Notebook;
  books: readonly Notebook[];
  onClose: () => void;
  /** Resolves true when the notebook was saved. */
  onSave: (cover: CoverChoice) => Promise<boolean>;
}) {
  const before = props.book ? lookOf(props.book) : undefined;
  const [title, setTitle] = createSignal(props.book?.title ?? "");
  const [look, setLook] = createStore<CoverLook>({ ...(before ?? freshCover(props.books)) });
  const [busy, setBusy] = createSignal(false);
  const form = createUniqueId();

  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    const name = title().trim();
    if (!name || busy()) return;
    setBusy(true);
    const saved = await props.onSave(changedCover(name, look, before));
    if (!saved) setBusy(false);
  };

  return (
    <Dialog
      open
      size="medium"
      title={props.book ? "Edit notebook" : "New notebook"}
      onClose={props.onClose}
      footer={
        <>
          <Button kind="quiet" onClick={props.onClose}>
            Cancel
          </Button>
          <Button kind="primary" type="submit" form={form} disabled={!title().trim() || busy()}>
            {props.book ? "Save changes" : "Create notebook"}
          </Button>
        </>
      }
    >
      <form id={form} class="nb-form" onSubmit={(e) => void save(e)}>
        <div class="nb-form-book" aria-hidden="true">
          <Cover title={title()} {...look} pages={props.book?.pages ?? 0} />
        </div>
        <div class="nb-form-fields">
          <label class="nb-form-title">
            Title
            <input
              class="ui-field"
              type="text"
              autofocus
              autocomplete="off"
              maxLength={120}
              placeholder="Name this notebook"
              value={title()}
              onInput={(e) => setTitle(e.currentTarget.value)}
              onFocus={(e) => e.currentTarget.select()}
            />
          </label>
          <CoverFields look={look} set={setLook} />
        </div>
      </form>
    </Dialog>
  );
}
