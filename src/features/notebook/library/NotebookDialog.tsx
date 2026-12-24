import { createSignal, createUniqueId, For } from "solid-js";
import type { CoverSymbol, Notebook } from "../../../lib/contracts";
import { Button, Dialog } from "../../../ui";
import type { Cover as CoverChoice } from "../pages";
import { Cover, SymbolArt } from "./Cover";
import { COLOURS, freshCover, SYMBOL_NAMES } from "./choices";
import { SYMBOLS } from "./symbols";

/** Makes a notebook, or changes the title and cover of one. The cover shows as it is chosen. */
export function NotebookDialog(props: {
  /** Absent for a new notebook. */
  book?: Notebook;
  books: readonly Notebook[];
  onClose: () => void;
  /** Resolves true when the notebook was saved. */
  onSave: (cover: CoverChoice) => Promise<boolean>;
}) {
  const start = props.book ?? { title: "", ...freshCover(props.books) };
  const [title, setTitle] = createSignal(start.title);
  const [color, setColor] = createSignal(start.color);
  const [symbol, setSymbol] = createSignal(start.symbol);
  const [busy, setBusy] = createSignal(false);
  const form = createUniqueId();

  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    const name = title().trim();
    if (!name || busy()) return;
    setBusy(true);
    const saved = await props.onSave({ title: name, color: color(), symbol: symbol() });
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
          <Cover title={title()} color={color()} symbol={symbol()} pages={props.book?.pages ?? 0} />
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
          <fieldset>
            <legend>Cover colour</legend>
            <div class="nb-swatches">
              <For each={COLOURS}>
                {(choice) => (
                  <label class="nb-swatch" data-color={choice.value} title={choice.name}>
                    <input
                      type="radio"
                      class="ui-hidden"
                      name={`${form}-colour`}
                      aria-label={choice.name}
                      checked={color() === choice.value}
                      onChange={() => setColor(choice.value)}
                    />
                    <span />
                  </label>
                )}
              </For>
            </div>
          </fieldset>
          <fieldset>
            <legend>Symbol</legend>
            <div class="nb-symbols">
              <For each={Object.keys(SYMBOLS) as CoverSymbol[]}>
                {(choice) => (
                  <label class="nb-symbol" title={SYMBOL_NAMES[choice]}>
                    <input
                      type="radio"
                      class="ui-hidden"
                      name={`${form}-symbol`}
                      aria-label={SYMBOL_NAMES[choice]}
                      checked={symbol() === choice}
                      onChange={() => setSymbol(choice)}
                    />
                    <span>
                      <SymbolArt symbol={choice} />
                    </span>
                  </label>
                )}
              </For>
            </div>
          </fieldset>
        </div>
      </form>
    </Dialog>
  );
}
