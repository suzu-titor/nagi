/** What a person can do with themes. Every change is saved and can be seen at once. */
import { settings } from "../../lib/app-state";
import type { Settings } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import {
  MAX_NAME,
  MAX_THEMES,
  parseTheme,
  repairTheme,
  type Theme,
  ThemeError,
  writeTheme,
} from "../../lib/theme";
import { showToast } from "../../ui";
import { crossfade } from "../../ui/motion";
import { saveSection, saveSettings } from "../shell/data";
import { mode } from "./appearance";
import { allThemes, BUILT_IN } from "./presets";

export const customThemes = (): Theme[] => settings()?.customThemes ?? [];

const slot = (base: Theme["base"]) => (base === "dark" ? "darkTheme" : "lightTheme");

/** Changes the settings and the window in one step, so that nothing in it is ahead of the rest. */
export const cross = (patch: Partial<Settings>): Promise<unknown> =>
  new Promise((saved) => crossfade(() => saved(saveSettings(patch))));

/** Wears a theme. With Light or Dark fixed, choosing the other kind switches over. */
export function chooseTheme(theme: Theme): Promise<unknown> {
  const now = settings();
  if (!now) return Promise.resolve();
  const look = { ...now.look, [slot(theme.base)]: theme.id };
  const fixed = now.theme !== "system" && now.theme !== theme.base;
  return cross({ look, ...(fixed ? { theme: theme.base } : {}) });
}

/** A name nothing else has yet, such as "Sakura copy 2". */
export function freeName(wanted: string, themes: Theme[]): string {
  const taken = new Set(themes.map((t) => t.name.toLowerCase()));
  const short = wanted.slice(0, MAX_NAME);
  if (!taken.has(short.toLowerCase())) return short;
  for (let n = 2; ; n += 1) {
    const tail = ` ${n}`;
    const name = `${short.slice(0, MAX_NAME - tail.length).trimEnd()}${tail}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

export function freeId(name: string, themes: Theme[]): string {
  const stem =
    name
      .toLowerCase()
      .replace(/[^a-z\d]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 36) || "theme";
  const taken = new Set([...themes.map((t) => t.id), ...BUILT_IN]);
  let id = stem;
  for (let n = 2; taken.has(id); n += 1) id = `${stem}-${n}`;
  return id;
}

const isFull = () => {
  if (customThemes().length < MAX_THEMES) return false;
  showToast(`Nagi keeps up to ${MAX_THEMES} themes of your own. Delete one first.`, {
    error: true,
  });
  return true;
};

/** A new theme of the person's own that starts as this one. Not saved yet. */
export function copyOf(theme: Theme): Theme {
  const themes = allThemes(customThemes());
  const name = freeName(`${theme.name} copy`, themes);
  return {
    ...theme,
    colors: { ...theme.colors },
    backdrop: [...theme.backdrop],
    author: "",
    name,
    id: freeId(name, themes),
  };
}

export async function duplicateTheme(theme: Theme): Promise<Theme | undefined> {
  if (isFull()) return undefined;
  const copy = copyOf(theme);
  await saveSettings({ customThemes: [...customThemes(), copy] });
  await chooseTheme(copy);
  return copy;
}

/** Saves an edited or new theme and wears it. Returns what was made readable. */
export async function saveTheme(draft: Theme): Promise<string[]> {
  const others = allThemes(customThemes()).filter((t) => t.id !== draft.id);
  const { theme, notices } = repairTheme({
    ...draft,
    name: freeName(draft.name.trim() || "My theme", others),
  });
  const known = customThemes().some((t) => t.id === theme.id);
  if (!known && isFull()) return notices;
  await saveSettings({
    customThemes: known
      ? customThemes().map((t) => (t.id === theme.id ? theme : t))
      : [...customThemes(), theme],
  });
  await chooseTheme(theme);
  return notices;
}

export async function deleteTheme(theme: Theme): Promise<void> {
  const before = customThemes();
  const look = settings()?.look;
  if (!look) return;
  const worn = look[slot(theme.base)] === theme.id;
  await saveSettings({ customThemes: before.filter((t) => t.id !== theme.id) });
  if (worn) {
    await saveSection("look", {
      [slot(theme.base)]: theme.base === "dark" ? "nagi-dark" : "nagi-light",
    });
  }
  showToast(`Deleted ${theme.name}`, {
    key: "theme-deleted",
    action: {
      label: "Undo",
      run: () => {
        // Put back only this one, so themes made meanwhile stay.
        const now = customThemes();
        const at = before.findIndex((t) => t.id === theme.id);
        const back = [...now.slice(0, at), theme, ...now.slice(at)];
        void saveSettings({ customThemes: back }).then(() =>
          worn ? saveSection("look", { [slot(theme.base)]: theme.id }) : undefined,
        );
      },
    },
  });
}

/** What happened, in words to show beside the buttons. */
export interface Outcome {
  message: string;
  failed: boolean;
}

const failure = (problem: string, cause: unknown): Outcome => ({
  failed: true,
  message:
    cause instanceof ThemeError || cause instanceof AppError
      ? `${problem}. ${cause.message}`
      : `${problem}. Try again.`,
});

/** Null when the person cancels. */
export async function importTheme(): Promise<Outcome | null> {
  try {
    const text = await call("theme_import");
    if (text === null) return null;
    const { theme, notices } = parseTheme(text);
    if (isFull()) return null;
    const themes = allThemes(customThemes());
    const name = freeName(theme.name, themes);
    const added = { ...theme, name, id: freeId(name, themes) };
    await saveSettings({ customThemes: [...customThemes(), added] });
    await chooseTheme(added);
    const elsewhere = settings()?.theme === "system" && added.base !== mode();
    return {
      failed: false,
      message: [
        `Imported ${added.name}.`,
        ...(elsewhere ? [`It is used when Windows is ${added.base}.`] : []),
        ...notices,
      ].join(" "),
    };
  } catch (cause) {
    return failure("Couldn't import that theme", cause);
  }
}

export async function exportTheme(theme: Theme): Promise<Outcome | null> {
  try {
    const saved = await call("theme_export", { name: theme.name, text: writeTheme(theme) });
    return saved ? { failed: false, message: `Saved ${theme.name} as a theme file.` } : null;
  } catch (cause) {
    return failure("Couldn't export that theme", cause);
  }
}
