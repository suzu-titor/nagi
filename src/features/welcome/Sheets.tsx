/** What there is to choose at each step, on a sheet of paper beside the words. */
import { open } from "@tauri-apps/plugin-dialog";
import { createSignal, createUniqueId, For, onMount, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import type { Space } from "../../lib/commands/spaces";
import { AppError, call } from "../../lib/ipc";
import { PRIVACY } from "../../lib/prefs/use";
import { Button, Icon, Segmented } from "../../ui";
import { KeeperMark } from "../passwords/KeeperMark";
import { KEEPERS, sayStage, usePasswords } from "../passwords/keepers";
import { Toggle } from "../settings/parts";
import { saveSection, saveSettings } from "../shell/data";
import { isFestive } from "../sky/season";
import { SpaceMark } from "../spaces";
import { INTERNET, loadSpaces, spaces, TINTS } from "../spaces/state";
import { look, mode, WindowPreview } from "../themes";
import { chooseTheme } from "../themes/library";
import { Picker } from "../themes/Picker";
import { allThemes, themeFor } from "../themes/presets";
import type { Bring } from "./bring";
import { bookmarksOf } from "./model";
import { T3Dialog } from "./T3Dialog";

/** Browser import list, also reused inside Settings -> BringDialog. */
export function BringSheet(props: { bring: Bring; hideFileButton?: boolean }) {
  const b = props.bring;
  const days = () => (settings()?.privacy ?? PRIVACY).historyDays;
  return (
    <>
      <Show
        when={b.sources()?.length}
        fallback={
          <p class="wl-empty" role="status">
            {b.sources()
              ? "Nagi found no bookmarks in another browser here. If yours are somewhere else, export them to a file there and choose it."
              : "Looking for your other browsers…"}
          </p>
        }
      >
        <ul class="wl-choices" aria-label="Browsers on this computer">
          <For each={b.sources()}>
            {(source) => (
              <li>
                <label class="wl-choice">
                  <Show
                    when={source.icon}
                    fallback={
                      <span class="wl-letter" aria-hidden="true">
                        {source.browser.slice(0, 1)}
                      </span>
                    }
                  >
                    {(icon) => <img class="wl-icon" src={icon()} alt="" draggable={false} />}
                  </Show>
                  <span class="wl-what">
                    <span>
                      {source.browser}
                      <Show when={source.profile}>
                        <small> {source.profile}</small>
                      </Show>
                    </span>
                    <small>{bookmarksOf(source.bookmarks)}</small>
                  </span>
                  <input
                    type="checkbox"
                    disabled={b.busy()}
                    checked={b.chosen().includes(source.id)}
                    onChange={(e) => b.choose(source.id, e.currentTarget.checked)}
                  />
                </label>
              </li>
            )}
          </For>
        </ul>
        <div class="wl-rows">
          <Toggle
            label="Bookmarks"
            on={b.what().bookmarks}
            disabled={b.busy()}
            set={(bookmarks) => b.want({ bookmarks })}
          />
          <Toggle
            label="History"
            note={days() ? `The last ${days()} days` : undefined}
            on={b.what().history}
            disabled={b.busy()}
            set={(history) => b.want({ history })}
          />
        </div>
      </Show>
      <Show when={!props.hideFileButton}>
        <div class="wl-foot">
          <Button disabled={b.busy()} onClick={() => void b.file()}>
            Bookmarks from a file…
          </Button>
        </div>
      </Show>
    </>
  );
}

/**
 * Unified optional import step for Welcome: shows only what was really found on
 * this PC (browsers, T3 Code), with notebooks, bookmark files and password
 * managers tucked cleanly under "More".
 */
export function BringAllSheet(props: { bring: Bring }) {
  const b = props.bring;
  const [t3Here, setT3Here] = createSignal(false);
  const [t3Open, setT3Open] = createSignal(false);
  const [moreOpen, setMoreOpen] = createSignal(false);
  const [noteStatus, setNoteStatus] = createSignal<string | null>(null);
  const [importingNotes, setImportingNotes] = createSignal(false);

  onMount(() => {
    void call("bring_t3_here")
      .then((here) => setT3Here(here === true))
      .catch(() => {});
  });

  const hasBrowsers = () => (b.sources()?.length ?? 0) > 0;
  const scanned = () => b.sources() !== null;
  const nothingFound = () => scanned() && !hasBrowsers() && !t3Here();

  const importMarkdown = async () => {
    if (importingNotes()) return;
    setImportingNotes(true);
    setNoteStatus(null);
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: "Choose an Obsidian vault or unpacked Notion folder",
      });
      if (typeof picked !== "string") return;
      const target = await call("space_open", { id: "study" });
      const res = await call("note_import", { workspaceId: target.id, directory: picked });
      const pages = res.pages === 1 ? "1 page" : `${res.pages} pages`;
      const books = res.notebooks === 1 ? "1 notebook" : `${res.notebooks} notebooks`;
      setNoteStatus(`Brought ${pages} into ${books} in Study.`);
    } catch (cause) {
      setNoteStatus(
        cause instanceof AppError
          ? cause.message
          : "Couldn't import that folder. Choose a folder containing Markdown files.",
      );
    } finally {
      setImportingNotes(false);
    }
  };

  return (
    <div class="wl-bring-all">
      <Show when={!scanned()}>
        <p class="wl-empty" role="status">
          Looking for browsers and tools on this computer…
        </p>
      </Show>

      <Show when={hasBrowsers()}>
        <div class="wl-section">
          <BringSheet bring={b} hideFileButton />
        </div>
      </Show>

      <Show when={t3Here()}>
        <div class="wl-found-row">
          <div class="wl-what">
            <span>T3 Code threads</span>
            <small>Copy conversations into their projects in Build. T3 Code keeps its own.</small>
          </div>
          <Button onClick={() => setT3Open(true)}>Choose threads…</Button>
        </div>
      </Show>

      <Show when={nothingFound()}>
        <p class="wl-empty" role="status">
          No other browsers or T3 Code were found on this computer. You can still import files under
          More below.
        </p>
      </Show>

      <div class="wl-more">
        <button
          type="button"
          class="wl-more-toggle"
          aria-expanded={moreOpen()}
          onClick={() => setMoreOpen((v) => !v)}
        >
          <Icon name={moreOpen() ? "down" : "right"} size={13} />
          <span>More</span>
          <small>Notebooks, bookmark files, passwords</small>
        </button>

        <Show when={moreOpen()}>
          <div class="wl-more-body">
            <div class="wl-found-row">
              <div class="wl-what">
                <span>Obsidian or Notion notebooks</span>
                <small role="status">
                  {noteStatus() ?? "Import a folder of Markdown pages into your Study notebooks."}
                </small>
              </div>
              <Button disabled={importingNotes()} onClick={() => void importMarkdown()}>
                {importingNotes() ? "Importing…" : "Choose folder…"}
              </Button>
            </div>

            <div class="wl-found-row">
              <div class="wl-what">
                <span>Bookmarks from a file</span>
                <small>Import an HTML file exported from any browser.</small>
              </div>
              <Button disabled={b.busy()} onClick={() => void b.file()}>
                Choose file…
              </Button>
            </div>

            <div class="wl-more-keepers">
              <p class="wl-subhead">Passwords</p>
              <PasswordsSheet />
            </div>
          </div>
        </Show>
      </div>

      <T3Dialog open={t3Open()} onClose={() => setT3Open(false)} />
    </div>
  );
}

export function PasswordsSheet() {
  const name = createUniqueId();
  const { status, retry } = usePasswords();
  const kept = () => (settings()?.privacy ?? PRIVACY).passwords;
  return (
    <ul class="wl-choices wl-keepers">
      <For each={KEEPERS}>
        {(keeper) => {
          const mine = () => (status()?.keeper === keeper.id ? status() : null);
          return (
            <li>
              <label class="wl-choice">
                <KeeperMark keeper={keeper.id} size={22} />
                <span class="wl-what">
                  <span>{keeper.name}</span>
                  {/* What it is doing takes the note's place, so nothing on the sheet moves. */}
                  <small role="status">
                    {(kept() === keeper.id && sayStage(mine())) || keeper.note}
                  </small>
                </span>
                <input
                  type="radio"
                  name={name}
                  checked={kept() === keeper.id}
                  onChange={() => void saveSection("privacy", { passwords: keeper.id })}
                />
              </label>
              <Show when={kept() === keeper.id && mine()?.stage === "failed"}>
                <Button class="wl-retry" data-size="small" onClick={retry}>
                  Try again
                </Button>
              </Show>
            </li>
          );
        }}
      </For>
    </ul>
  );
}

const QUICK_MODES = [
  { name: "Personal", icon: "home", tint: "moss" },
  { name: "Chill", icon: "calm", tint: "dusk" },
  { name: "Side projects", icon: "build", tint: "clay" },
] as const;

/** Mode customization step built directly on `src/features/spaces/state.ts`. */
export function ModesSheet() {
  const [name, setName] = createSignal("");
  const [tint, setTint] = createSignal<string>(TINTS[3]?.id ?? "moss");
  const [busy, setBusy] = createSignal(false);
  const [problem, setProblem] = createSignal<string | null>(null);
  const [editingId, setEditingId] = createSignal<string | null>(null);
  const [editName, setEditName] = createSignal("");

  onMount(() => {
    void loadSpaces().catch(() => {});
  });

  const editable = () => spaces().filter((s) => s.id !== INTERNET);
  const hasName = (label: string) =>
    spaces().some((s) => s.name.toLowerCase() === label.toLowerCase());

  const saveMode = async (modeName: string, icon: string, modeTint: string, id?: string) => {
    const clean = modeName.trim();
    if (!clean || busy()) return;
    setBusy(true);
    setProblem(null);
    try {
      await call("space_save", { id: id ?? null, name: clean, icon, tint: modeTint });
      await loadSpaces();
      if (!id) setName("");
      setEditingId(null);
    } catch (cause) {
      setProblem(cause instanceof AppError ? cause.message : "Couldn't save that mode.");
    } finally {
      setBusy(false);
    }
  };

  const recolor = async (space: Space, nextTint: string) => {
    if (space.tint === nextTint || busy()) return;
    await saveMode(space.name, space.icon, nextTint, space.id);
  };

  const removeMode = async (space: Space) => {
    if (busy() || space.id === INTERNET || space.id === "work") return;
    setBusy(true);
    setProblem(null);
    try {
      await call("space_remove", { id: space.id });
      await loadSpaces();
    } catch (cause) {
      setProblem(cause instanceof AppError ? cause.message : "Couldn't remove that mode.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="wl-modes">
      <ul class="wl-mode-list" aria-label="Your modes">
        <For each={editable()}>
          {(space) => {
            const isEditing = () => editingId() === space.id;
            return (
              <li class="wl-mode-row">
                <div class="wl-mode-top">
                  <SpaceMark space={space} />
                  <Show
                    when={isEditing()}
                    fallback={
                      <span class="wl-mode-name">
                        {space.name}
                        <Show when={space.id === "work"}>
                          <small> Default for new projects</small>
                        </Show>
                      </span>
                    }
                  >
                    <form
                      class="wl-mode-rename"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void saveMode(editName(), space.icon, space.tint, space.id);
                      }}
                    >
                      <input
                        type="text"
                        aria-label={`Rename ${space.name}`}
                        maxLength={40}
                        value={editName()}
                        onInput={(e) => setEditName(e.currentTarget.value)}
                      />
                      <Button kind="primary" type="submit" disabled={busy() || !editName().trim()}>
                        Save
                      </Button>
                    </form>
                  </Show>
                  <div class="wl-mode-actions">
                    <Show when={!isEditing()}>
                      <Button
                        kind="quiet"
                        onClick={() => {
                          setEditingId(space.id);
                          setEditName(space.name);
                        }}
                      >
                        Rename
                      </Button>
                    </Show>
                    <Show when={space.id !== "work" && space.id !== "study"}>
                      <Button
                        kind="quiet"
                        aria-label={`Remove ${space.name}`}
                        disabled={busy()}
                        onClick={() => void removeMode(space)}
                      >
                        Remove
                      </Button>
                    </Show>
                  </div>
                </div>
                <fieldset class="wl-tints" aria-label={`Tint for ${space.name}`}>
                  <For each={TINTS}>
                    {(t) => (
                      <button
                        type="button"
                        class="wl-tint"
                        data-tint={t.id}
                        aria-label={t.label}
                        aria-pressed={space.tint === t.id}
                        title={t.label}
                        onClick={() => void recolor(space, t.id)}
                      />
                    )}
                  </For>
                </fieldset>
              </li>
            );
          }}
        </For>
      </ul>

      <div class="wl-mode-add">
        <div class="wl-mode-presets">
          <For each={QUICK_MODES.filter((p) => !hasName(p.name))}>
            {(preset) => (
              <Button
                kind="quiet"
                disabled={busy()}
                onClick={() => void saveMode(preset.name, preset.icon, preset.tint)}
              >
                + {preset.name}
              </Button>
            )}
          </For>
        </div>

        <form
          class="wl-mode-form"
          onSubmit={(e) => {
            e.preventDefault();
            void saveMode(name(), "star", tint());
          }}
        >
          <input
            type="text"
            class="ui-field"
            aria-label="New mode name"
            placeholder="Add your own mode"
            maxLength={40}
            value={name()}
            onInput={(e) => {
              setName(e.currentTarget.value);
              setProblem(null);
            }}
          />
          <fieldset class="wl-tints" aria-label="New mode tint">
            <For each={TINTS}>
              {(t) => (
                <button
                  type="button"
                  class="wl-tint"
                  data-tint={t.id}
                  aria-label={t.label}
                  aria-pressed={tint() === t.id}
                  title={t.label}
                  onClick={() => setTint(t.id)}
                />
              )}
            </For>
          </fieldset>
          <Button kind="plain" type="submit" disabled={busy() || !name().trim()}>
            Add mode
          </Button>
        </form>
        <Show when={problem()}>
          {(err) => (
            <p class="wl-problem" role="alert">
              {err()}
            </p>
          )}
        </Show>
      </div>
    </div>
  );
}

const MODES = [
  { value: "system", label: "Match Windows" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const;

export function LookSheet() {
  const own = () => settings()?.customThemes ?? [];
  const id = () => (mode() === "dark" ? look().darkTheme : look().lightTheme);
  const themes = () => allThemes(own()).filter((t) => t.base === mode() && !isFestive(t));
  return (
    <>
      <Segmented
        label="Light or dark"
        value={settings()?.theme ?? "system"}
        options={[...MODES]}
        onChange={(theme) => void saveSettings({ theme })}
      />
      <Picker
        label="Theme"
        class="th-themes wl-themes"
        items={themes()}
        chosen={(t) => t.id === themeFor(mode(), id(), own()).id}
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
    </>
  );
}
