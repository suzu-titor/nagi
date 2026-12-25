import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  Index,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { createStore, unwrap } from "solid-js/store";
import { isHex, isLight, mix } from "../../lib/colour";
import { COLOUR_NAMES, MAX_NAME, repairTheme, type Theme, type ThemeColors } from "../../lib/theme";
import { Button, IconButton } from "../../ui";
import { setDraftTheme } from "./appearance";

const LABELS: Record<keyof ThemeColors, string> = {
  chrome: "Window and toolbar",
  sidebar: "Sidebar",
  surface: "Pages and panels",
  field: "Fields",
  raised: "Raised parts",
  ink: "Text",
  accent: "Main buttons and switches",
  onAccent: "Text on main buttons",
  float: "Menus",
  floatInk: "Menu text",
  page: "New tab and greeting",
};

/** A picker and the same value in letters, for typing or pasting a colour. */
function Colour(props: { label: string; value: string; set: (hex: string) => void }) {
  const id = createUniqueId();
  const [typed, setTyped] = createSignal(props.value);
  const [wrong, setWrong] = createSignal(false);
  createEffect(() => {
    setTyped(props.value);
    setWrong(false);
  });
  const type = (text: string) => {
    setTyped(text);
    const value = text.trim().startsWith("#") ? text.trim() : `#${text.trim()}`;
    setWrong(!isHex(value));
    if (isHex(value)) props.set(value.toLowerCase());
  };
  return (
    <div class="th-colour">
      <label for={id}>{props.label}</label>
      <input
        type="color"
        aria-label={`${props.label}, pick a colour`}
        value={props.value}
        onInput={(e) => props.set(e.currentTarget.value)}
      />
      <input
        id={id}
        type="text"
        class="ui-field th-hex"
        spellcheck={false}
        autocomplete="off"
        maxLength={7}
        value={typed()}
        aria-invalid={wrong()}
        onInput={(e) => type(e.currentTarget.value)}
        onBlur={() => {
          setTyped(props.value);
          setWrong(false);
        }}
      />
    </div>
  );
}

/**
 * Changes show on the whole window as they are made. What cannot be read is shown
 * already repaired, so the editor can never hide itself.
 */
export function ThemeEditor(props: {
  theme: Theme;
  save: (theme: Theme) => void;
  cancel: () => void;
}) {
  const [draft, setDraft] = createStore<Theme>(structuredClone(unwrap(props.theme)));
  const repaired = createMemo(() =>
    repairTheme({
      ...draft,
      colors: { ...draft.colors },
      backdrop: [...draft.backdrop],
    }),
  );
  createEffect(() => setDraftTheme(repaired().theme));
  onCleanup(() => setDraftTheme(null));
  const heading = createUniqueId();
  const nameId = createUniqueId();
  let name!: HTMLInputElement;
  onMount(() => {
    name.focus({ preventScroll: true });
    name.scrollIntoView?.({ block: "nearest" });
  });

  const addBackdrop = () => {
    const page = draft.colors.page;
    const toward = isLight(page) ? draft.colors.accent : "#ffffff";
    setDraft("backdrop", (stops) =>
      stops.length ? [...stops, page] : [mix(page, toward, 0.25), page],
    );
  };

  return (
    <form
      class="th-editor"
      aria-labelledby={heading}
      onSubmit={(e) => {
        e.preventDefault();
        props.save(structuredClone(unwrap(draft)));
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        // Puts the edit away, not the whole of Settings.
        e.preventDefault();
        e.stopPropagation();
        props.cancel();
      }}
    >
      <h4 id={heading}>Edit theme</h4>
      <div class="th-name-field">
        <label for={nameId}>Name</label>
        <input
          ref={name}
          id={nameId}
          type="text"
          class="ui-field"
          maxLength={MAX_NAME}
          value={draft.name}
          onInput={(e) => setDraft("name", e.currentTarget.value)}
        />
      </div>
      <div class="th-colours">
        <Index each={COLOUR_NAMES}>
          {(key) => (
            <Colour
              label={LABELS[key()]}
              value={draft.colors[key()]}
              set={(value) => setDraft("colors", key(), value)}
            />
          )}
        </Index>
      </div>
      <fieldset class="th-backdrop">
        <legend>New tab gradient, top to bottom</legend>
        <div class="th-colours">
          <Index each={draft.backdrop}>
            {(stop, i) => (
              <Colour
                label={`Gradient colour ${i + 1}`}
                value={stop()}
                set={(value) => setDraft("backdrop", i, value)}
              />
            )}
          </Index>
        </div>
        <div class="th-actions">
          <Show when={draft.backdrop.length < 3}>
            <Button icon="plus" onClick={addBackdrop}>
              {draft.backdrop.length ? "Add a third colour" : "Add a gradient"}
            </Button>
          </Show>
          <Show when={draft.backdrop.length}>
            <Button kind="quiet" onClick={() => setDraft("backdrop", [])}>
              Remove the gradient
            </Button>
          </Show>
        </div>
      </fieldset>
      <Show when={repaired().notices.length}>
        <div class="th-notice" role="status">
          <p>So everything stays readable, saving will keep these changes:</p>
          <ul>
            <Index each={repaired().notices}>{(notice) => <li>{notice()}</li>}</Index>
          </ul>
        </div>
      </Show>
      <div class="th-actions">
        <Button kind="primary" type="submit">
          Save theme
        </Button>
        <Button kind="quiet" onClick={() => props.cancel()}>
          Cancel
        </Button>
        <IconButton
          icon="reload"
          label="Undo all changes to this theme"
          onClick={() => setDraft(structuredClone(unwrap(props.theme)))}
        />
      </div>
    </form>
  );
}
