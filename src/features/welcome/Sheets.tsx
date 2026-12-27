/** What there is to choose at each step, on a sheet of paper beside the words. */
import { createSignal, createUniqueId, For, onMount, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { isWindows } from "../../lib/platform";
import { ENGINES } from "../../lib/prefs/search";
import { GENERAL, PRIVACY } from "../../lib/prefs/use";
import { Button, Segmented } from "../../ui";
import { KeeperMark } from "../passwords/KeeperMark";
import { KEEPERS, sayStage, usePasswords } from "../passwords/keepers";
import { DefaultBrowser } from "../settings/DefaultBrowser";
import { Choice, Toggle } from "../settings/parts";
import { attempt, saveSection, saveSettings } from "../shell/data";
import { isFestive } from "../sky/season";
import { look, mode, WindowPreview } from "../themes";
import { chooseTheme } from "../themes/library";
import { Picker } from "../themes/Picker";
import { allThemes, themeFor } from "../themes/presets";
import type { Bring } from "./bring";
import { bookmarksOf } from "./model";

export function BringSheet(props: { bring: Bring }) {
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
      <div class="wl-foot">
        <Button disabled={b.busy()} onClick={() => void b.file()}>
          Bookmarks from a file…
        </Button>
      </div>
    </>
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

const MODES = [
  { value: "system", label: "Match the system" },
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

export function RestSheet() {
  const [blocks, setBlocks] = createSignal(true);
  onMount(
    () =>
      void call("shield_status")
        .then((now) => setBlocks(now.on))
        .catch(() => {}),
  );
  const engine = () => settings()?.searchUrl ?? "";
  const engines = () => {
    const known = ENGINES.map((e) => ({ value: e.url, label: e.name }));
    return known.some((e) => e.value === engine())
      ? known
      : [...known, { value: engine(), label: "Your own" }];
  };
  return (
    <div class="wl-rows">
      <Show when={isWindows()}>
        <DefaultBrowser />
      </Show>
      <Choice
        label="Search with"
        value={engine()}
        options={engines()}
        set={(searchUrl) => void saveSettings({ searchUrl })}
      />
      <Show when={isWindows()}>
        <Toggle
          label="Stop ads and trackers with Mist"
          on={blocks()}
          set={(on) => {
            setBlocks(on);
            void attempt("Couldn't change that", async () => {
              try {
                setBlocks((await call("shield_set_on", { on })).on);
              } catch (cause) {
                setBlocks(!on);
                throw cause;
              }
            });
          }}
        />
      </Show>
      <Toggle
        label="Look for new versions"
        note="Asks GitHub once a day. You choose when to update."
        on={(settings()?.general ?? GENERAL).updates}
        set={(updates) => void saveSection("general", { updates })}
      />
    </div>
  );
}
