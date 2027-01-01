import { createSignal, For, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import type { Theme } from "../../lib/theme";
import { Button, Segmented } from "../../ui";
import { Group, Row } from "../settings/parts";
import { inSeason, isFestive } from "../sky/season";
import { chosenTheme, look, mode, shownTheme } from "./appearance";
import {
  chooseTheme,
  copyOf,
  cross,
  customThemes,
  deleteTheme,
  duplicateTheme,
  exportTheme,
  importTheme,
  type Outcome,
  saveTheme,
} from "./library";
import { Picker } from "./Picker";
import { allThemes, HOLIDAY, themeFor } from "./presets";
import { ThemeEditor } from "./ThemeEditor";
import { WindowPreview } from "./WindowPreview";
import "./themes.css";

const MODES = [
  { value: "system", label: "Match Windows" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const;

/** The themes of one side, light or dark, as little windows. */
function Side(props: { base: Theme["base"] }) {
  const follows = () => (settings()?.theme ?? "system") === "system";
  const label = () => {
    if (follows()) return `When Windows is ${props.base}`;
    return props.base === "light" ? "Light themes" : "Dark themes";
  };
  const chosen = () =>
    themeFor(
      props.base,
      props.base === "dark" ? look().darkTheme : look().lightTheme,
      customThemes(),
    );
  // One for the holidays stays in the row of whoever wears it, once its season is over.
  const themes = () =>
    allThemes(customThemes()).filter(
      (t) =>
        t.base === props.base && (!isFestive(t) || (!inSeason(Date.now()) && t.id === chosen().id)),
    );
  // With Light or Dark fixed, the other side's choice is kept but not worn.
  const worn = () => mode() === props.base;
  return (
    <Row label={label()} also="theme colour scheme preset" wide>
      <Picker
        label={label()}
        class={worn() ? "th-themes" : "th-themes th-idle"}
        items={themes()}
        chosen={(t) => t.id === chosen().id}
        choose={(t) => void chooseTheme(t)}
        name={(t) => t.name}
      >
        {(theme) => (
          <>
            <WindowPreview theme={theme} look={look()} />
            <span class="th-label">{theme.name}</span>
          </>
        )}
      </Picker>
    </Row>
  );
}

/** The two Christmas themes, for as long as they are offered. */
function Holidays() {
  const wears = (theme: Theme) =>
    (theme.base === "dark" ? look().darkTheme : look().lightTheme) === theme.id;
  return (
    <Row label="For the holidays, until 6 January" also="theme christmas winter snow" wide>
      <Picker
        label="For the holidays"
        class="th-themes"
        items={HOLIDAY}
        chosen={(t) => t.id === chosenTheme().id}
        choose={(t) => void chooseTheme(t)}
        name={(t) =>
          wears(t) && t.base !== mode() ? `${t.name}, worn when it is ${t.base}` : t.name
        }
      >
        {(theme) => (
          <>
            <WindowPreview theme={theme} look={look()} />
            <span class="th-label">{theme.name}</span>
          </>
        )}
      </Picker>
    </Row>
  );
}

export function ThemeSettings() {
  const [editing, setEditing] = createSignal<Theme | null>(null);
  const [outcome, setOutcome] = createSignal<Outcome | null>(null);
  /** The button that opened the editor takes the keyboard back when it closes. */
  let openedFrom: HTMLElement | null = null;
  const edit = (theme: Theme) => {
    openedFrom = document.activeElement as HTMLElement | null;
    setOutcome(null);
    setEditing(theme);
  };
  const close = () => {
    setEditing(null);
    queueMicrotask(() => openedFrom?.isConnected && openedFrom.focus());
  };
  const save = async (theme: Theme) => {
    const notices = await saveTheme(theme);
    close();
    if (notices.length) setOutcome({ failed: false, message: notices.join(" ") });
  };
  const report = async (work: () => Promise<Outcome | null>) => {
    setOutcome(null);
    setOutcome(await work());
  };

  return (
    <Group title="Theme">
      <Row label="Light or dark" also="mode dark mode light mode appearance">
        <Segmented
          label="Light or dark"
          value={settings()?.theme ?? "system"}
          options={[...MODES]}
          onChange={(theme) => void cross({ theme })}
        />
      </Row>
      <WindowPreview theme={shownTheme()} look={look()} words />
      <Show when={inSeason(Date.now())}>
        <Holidays />
      </Show>
      <Side base="light" />
      <Side base="dark" />
      <Show when={customThemes().length}>
        <div class="st-row" data-wide>
          <span class="st-name">Your themes</span>
          <ul class="th-own" aria-label="Your themes">
            <For each={customThemes()}>
              {(theme) => (
                <li data-setting={`${theme.name} own theme`}>
                  <button type="button" class="th-own-name" onClick={() => void chooseTheme(theme)}>
                    <WindowPreview theme={theme} look={look()} />
                    <span>{theme.name}</span>
                    <small>{theme.base === "dark" ? "Dark" : "Light"}</small>
                  </button>
                  <For
                    each={[
                      { word: "Edit", run: () => edit(theme) },
                      { word: "Duplicate", run: () => void duplicateTheme(theme) },
                      { word: "Export", run: () => void report(() => exportTheme(theme)) },
                      { word: "Delete", run: () => void deleteTheme(theme) },
                    ]}
                  >
                    {(action) => (
                      <Button
                        kind="quiet"
                        data-size="small"
                        aria-label={`${action.word} ${theme.name}`}
                        onClick={action.run}
                      >
                        {action.word}
                      </Button>
                    )}
                  </For>
                </li>
              )}
            </For>
          </ul>
        </div>
      </Show>
      <div class="th-actions" data-setting="make create import export share theme file nagitheme">
        <Button
          icon="edit"
          disabled={editing() !== null}
          aria-label={`Make your own from ${chosenTheme().name}`}
          onClick={() => edit(copyOf(chosenTheme()))}
        >
          Make your own
        </Button>
        <Button icon="folder" onClick={() => void report(importTheme)}>
          Import a theme
        </Button>
        {/* A theme of your own has this word in the list above. */}
        <Show when={!customThemes().some((t) => t.id === chosenTheme().id)}>
          <Button
            kind="quiet"
            aria-label={`Export ${chosenTheme().name}`}
            onClick={() => void report(() => exportTheme(chosenTheme()))}
          >
            Export
          </Button>
        </Show>
      </div>
      <Show when={outcome()}>
        {(o) => (
          <p class="th-outcome" role={o().failed ? "alert" : "status"} data-failed={o().failed}>
            {o().message}
          </p>
        )}
      </Show>
      <Show when={editing()} keyed>
        {(theme) => <ThemeEditor theme={theme} save={(t) => void save(t)} cancel={close} />}
      </Show>
    </Group>
  );
}
