import { createSignal, createUniqueId, For, Show } from "solid-js";
import type { CoverColor, CoverSymbol, CoverTexture, Notebook } from "../../../lib/contracts";
import { Button, Segmented } from "../../../ui";
import type { Cover } from "../pages";
import { SymbolArt } from "./Cover";
import { COLOURS, SYMBOL_NAMES, TEXTURES } from "./choices";
import { base64Of, pictureOf, smallPicture } from "./pictures";
import { SYMBOLS } from "./symbols";

/** A cover while it is being chosen. */
export interface CoverLook {
  color: CoverColor;
  symbol: CoverSymbol;
  texture: CoverTexture;
  /** An address the page can show. */
  picture: string | null;
}

export const lookOf = (book: Notebook): CoverLook => {
  const { color, symbol, texture } = book;
  return { color, symbol, texture, picture: pictureOf(book) };
};

/** What has to be saved. A picture that stayed is not sent again. */
export const changedCover = (title: string, look: CoverLook, before?: CoverLook): Cover => {
  const { color, symbol, texture, picture } = look;
  const cover = { title, color, symbol, texture };
  if (picture === (before?.picture ?? null)) return cover;
  return { ...cover, picture: picture && base64Of(picture) };
};

/** Colour, symbol, texture and picture of a cover. The book beside it shows them at once. */
export function CoverFields(props: { look: CoverLook; set: (change: Partial<CoverLook>) => void }) {
  const name = createUniqueId();
  const [problem, setProblem] = createSignal("");
  let picker!: HTMLInputElement;
  const pick = async (file: File | undefined) => {
    picker.value = "";
    if (!file) return;
    setProblem("");
    try {
      props.set({ picture: await smallPicture(file) });
    } catch {
      setProblem("Nagi can't show this file. Choose a PNG, JPEG or WebP picture.");
    }
  };
  return (
    <>
      <fieldset>
        <legend>Cover colour</legend>
        <div class="nb-swatches">
          <For each={COLOURS}>
            {(choice) => (
              <label class="nb-swatch" data-color={choice.value} title={choice.name}>
                <input
                  type="radio"
                  class="ui-hidden"
                  name={`${name}-colour`}
                  aria-label={choice.name}
                  checked={props.look.color === choice.value}
                  onChange={() => props.set({ color: choice.value })}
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
                  name={`${name}-symbol`}
                  aria-label={SYMBOL_NAMES[choice]}
                  checked={props.look.symbol === choice}
                  onChange={() => props.set({ symbol: choice })}
                />
                <span>
                  <SymbolArt symbol={choice} />
                </span>
              </label>
            )}
          </For>
        </div>
      </fieldset>
      <div class="nb-material">
        <Segmented
          label="Cover material"
          look="inset"
          value={props.look.texture}
          options={TEXTURES}
          onChange={(texture) => props.set({ texture })}
        />
        <input
          ref={picker}
          type="file"
          hidden
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => void pick(e.currentTarget.files?.[0])}
        />
        <Button onClick={() => picker.click()}>
          {props.look.picture ? "Change picture…" : "Add a picture…"}
        </Button>
        <Show when={props.look.picture}>
          <Button kind="quiet" onClick={() => props.set({ picture: null })}>
            Remove picture
          </Button>
        </Show>
      </div>
      <Show when={problem()}>
        <p class="nb-save-error" role="alert">
          {problem()}
        </p>
      </Show>
    </>
  );
}
