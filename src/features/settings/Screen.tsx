import { createEffect, createSignal, For, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { Dynamic } from "solid-js/web";
import { settings } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { appear, holdOverlay, Icon, IconButton, modalOpen } from "../../ui";
import { look, shownTheme } from "../themes/appearance";
import { WindowPreview } from "../themes/WindowPreview";
import { CATEGORIES, VIEWS } from "./categories";
import { markMatches } from "./search";
import { type CategoryId, closeSettings, openSettings, type Place, settingsPlace } from "./state";
import "./settings.css";

/** How long the row a search led to stays marked. */
const FOUND = 1600;

/**
 * Gives a page the keyboard after Settings covered it. The page comes back a moment
 * later and can't take the keyboard before that, so this asks until it has, or until
 * the person has gone somewhere else.
 */
async function giveBack(id: string): Promise<void> {
  const at = document.activeElement;
  for (const wait of [60, 120, 240, 480]) {
    await new Promise((done) => setTimeout(done, wait));
    if (modalOpen() || document.activeElement !== at || !document.hasFocus()) return;
    await call("browser_focus", { id }).catch(() => {});
  }
}

function Surface(props: { place: Place; openUrl: (url: string) => void }) {
  holdOverlay({ modal: true });
  let root!: HTMLDivElement;
  let column!: HTMLDivElement;
  let field!: HTMLInputElement;
  const back = document.activeElement as HTMLElement | null;
  const from = props.place.from;

  const [query, setQuery] = createSignal("");
  const [navOpen, setNavOpen] = createSignal(false);
  const searching = () => query().trim() !== "";
  const [hits, setHits] = createSignal<HTMLElement[]>([]);
  const [at, setAt] = createSignal(0);
  /** A category is made when it is first looked at, and all of them for a search. */
  const [made, setMade] = createSignal(new Set<CategoryId>([props.place.category]));
  createEffect(() => {
    const wanted = searching() ? CATEGORIES.map((c) => c.id) : [props.place.category];
    setMade((old) => (wanted.every((id) => old.has(id)) ? old : new Set([...old, ...wanted])));
  });
  const view = () => (searching() || !props.place.view ? null : VIEWS[props.place.view]);

  const match = () => setHits(markMatches(column, query()));
  createEffect(
    on(query, () => {
      setAt(0);
      // After the categories a search asks for have been made.
      queueMicrotask(match);
    }),
  );
  createEffect(() => {
    const current = hits()[at()];
    for (const row of hits()) row.toggleAttribute("data-active", row === current);
    current?.scrollIntoView?.({ block: "nearest" });
  });

  /** Leaves the search and shows a row where it lives. */
  const openAt = (row: HTMLElement) => {
    const category = row.closest<HTMLElement>("[data-category]")?.dataset.category as CategoryId;
    setQuery("");
    openSettings(category);
    queueMicrotask(() => {
      markMatches(column, "");
      row.removeAttribute("data-active");
      row.scrollIntoView?.({ block: "center" });
      const control = row.querySelector<HTMLElement>(
        "input:not(:disabled), select, textarea, button:not(:disabled), [tabindex='0']",
      );
      control?.focus({ preventScroll: true });
      row.setAttribute("data-found", "");
      setTimeout(() => row.removeAttribute("data-found"), FOUND);
    });
  };

  const go = (category: CategoryId) => {
    setQuery("");
    setNavOpen(false);
    openSettings(category);
    column.parentElement?.scrollTo?.({ top: 0 });
  };

  /** The view it was opened at, from which Escape leads back to the window and not to its category. */
  let cameTo = untrack(() => props.place.view);
  createEffect(
    on(
      () => props.place.view,
      () => {
        cameTo = undefined;
      },
      { defer: true },
    ),
  );
  const onEscape = () => {
    if (navOpen()) {
      setNavOpen(false);
      root.querySelector<HTMLElement>(".se-nav-toggle")?.focus();
    } else if (searching()) {
      setQuery("");
      field.focus();
    } else if (props.place.view && props.place.view !== cameTo) openSettings(props.place.category);
    else closeSettings();
  };

  // In a narrow window the categories are a strip, and the one shown may lie beyond its end.
  createEffect(() => {
    const id = props.place.category;
    queueMicrotask(() =>
      root
        ?.querySelector(`.se-nav [data-id="${id}"]`)
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" }),
    );
  });

  onMount(() => {
    // The window behind is out of reach, apart from its own buttons and messages.
    const behind = [...(root.parentElement?.children ?? [])].filter(
      (el): el is HTMLElement =>
        el instanceof HTMLElement &&
        el !== root &&
        !el.inert &&
        !el.matches(".ui-caption, .ui-toast-host, .ui-menu, dialog, style"),
    );
    for (const el of behind) el.inert = true;

    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // A dialog or menu over Settings closes itself.
      if ((e.target as Element).closest?.("dialog, .ui-menu")) return;
      e.preventDefault();
      onEscape();
    };
    addEventListener("keydown", key);

    const changes = new MutationObserver(() => {
      if (searching()) match();
    });
    changes.observe(column, { subtree: true, childList: true, characterData: true });

    // Its desk and its sheet lie where the window's own do, so only the words come in.
    appear(root.querySelectorAll(".se-lead h1, .se-search, .se-nav, .se-sheet > *"));
    // Opened for its history, say, the words typed now are looked for there.
    const own = () => column.querySelector<HTMLElement>('input[type="search"]');
    if (!cameTo) field.focus();
    else if (own()) own()?.focus();
    else {
      column.tabIndex = -1;
      column.focus({ preventScroll: true });
      const arrives = new MutationObserver(() => {
        if (document.activeElement !== column) return arrives.disconnect();
        if (!own()) return;
        arrives.disconnect();
        own()?.focus();
      });
      arrives.observe(column, { subtree: true, childList: true });
      onCleanup(() => arrives.disconnect());
    }

    onCleanup(() => {
      removeEventListener("keydown", key);
      changes.disconnect();
      for (const el of behind) el.inert = false;
      queueMicrotask(() => {
        if (back?.isConnected && back !== document.body) back.focus({ preventScroll: true });
        if (from) void giveBack(from);
      });
    });
  });

  const step = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!hits().length) return;
      e.preventDefault();
      const by = e.key === "ArrowDown" ? 1 : -1;
      setAt((i) => (i + by + hits().length) % hits().length);
    } else if (e.key === "Enter") {
      const row = hits()[at()];
      if (row) openAt(row);
    }
  };

  const nav = (e: KeyboardEvent & { currentTarget: HTMLElement }) => {
    if ((e.target as Element).closest(".se-nav-toggle")) return;
    const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
    const index = CATEGORIES.findIndex((c) => c.id === props.place.category);
    const next = CATEGORIES[(index + by + CATEGORIES.length) % CATEGORIES.length];
    if (!next) return;
    go(next.id);
    e.currentTarget.querySelector<HTMLElement>(`[data-id="${next.id}"]`)?.focus();
  };

  const currentLabel = () =>
    CATEGORIES.find((c) => c.id === props.place.category)?.label ?? "Sections";

  return (
    <div ref={root} class="se" role="dialog" aria-modal="true" aria-label="Settings">
      {/* Where the bar of the window is, so it drags the window the same way. */}
      <header class="se-head" data-drag data-region="toolbar">
        <div class="se-lead">
          <IconButton icon="back" label="Close settings" keys="Esc" onClick={closeSettings} />
          <h1>Settings</h1>
        </div>
        <div class="se-search">
          <Icon name="search" size={14} />
          <input
            ref={field}
            type="search"
            aria-label="Search settings"
            placeholder="Search settings"
            spellcheck={false}
            autocomplete="off"
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={step}
          />
        </div>
      </header>
      <nav
        class="se-nav"
        aria-label="Settings categories"
        data-open={navOpen() ? "" : undefined}
        onKeyDown={nav}
      >
        <button
          type="button"
          class="se-nav-toggle"
          aria-expanded={navOpen()}
          aria-controls="se-nav-list"
          onClick={() => setNavOpen((v) => !v)}
        >
          <span>{currentLabel()}</span>
          <Icon name={navOpen() ? "up" : "down"} size={14} />
        </button>
        <div id="se-nav-list" class="se-nav-list">
          <For each={CATEGORIES}>
            {(category) => (
              <button
                type="button"
                data-id={category.id}
                aria-current={
                  !searching() && props.place.category === category.id ? "page" : undefined
                }
                tabIndex={props.place.category === category.id ? 0 : -1}
                onClick={() => go(category.id)}
              >
                {category.label}
              </button>
            )}
          </For>
        </div>
      </nav>
      <main class="se-sheet sheet">
        <p class="ui-hidden" role="status">
          {searching() ? `${hits().length} matching settings` : ""}
        </p>
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: Enter in the search field does this */}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: a shortcut for the pointer only */}
        <div
          ref={column}
          class="se-column"
          data-searching={searching() ? "" : undefined}
          data-wide={!searching() && props.place.category === "appearance" ? "" : undefined}
          onClick={(e) => {
            if (!searching()) return;
            const name = (e.target as Element).closest(".st-name");
            const row = name?.closest<HTMLElement>("[data-setting]");
            if (row && !(e.target as Element).closest("button, a, input, select")) openAt(row);
          }}
        >
          <Show when={view()} keyed>
            {(shown) => (
              <section class="se-view" aria-label={shown.title}>
                <button type="button" class="se-back" onClick={() => go(shown.category)}>
                  <Icon name="back" size={14} />
                  {CATEGORIES.find((c) => c.id === shown.category)?.label}
                </button>
                <h2>{shown.title}</h2>
                <Dynamic component={shown.page} openUrl={props.openUrl} />
              </section>
            )}
          </Show>
          <Show when={searching() && hits().length === 0}>
            <p class="se-none">No settings match “{query().trim()}”.</p>
          </Show>
          <For each={CATEGORIES}>
            {(category) => (
              <Show when={made().has(category.id)}>
                <section
                  class="se-category"
                  data-category={category.id}
                  aria-label={category.label}
                  hidden={!searching() && (props.place.category !== category.id || !!view())}
                >
                  <h2>
                    <Show when={searching()} fallback={category.label}>
                      <button
                        type="button"
                        onClick={() => {
                          const first = hits().find(
                            (row) =>
                              row.closest("[data-category]")?.getAttribute("data-category") ===
                              category.id,
                          );
                          if (first) openAt(first);
                        }}
                      >
                        {category.label}
                      </button>
                    </Show>
                  </h2>
                  <For each={category.sections}>{(section) => <Dynamic component={section} />}</For>
                </section>
              </Show>
            )}
          </For>
          <Show when={!searching() && props.place.category === "appearance"}>
            <div class="se-preview" aria-hidden="true">
              <WindowPreview theme={shownTheme()} look={look()} words />
            </div>
          </Show>
        </div>
      </main>
    </div>
  );
}

/** A full window over the workspace. Changes apply and save straight away. */
export function SettingsScreen(props: { openUrl: (url: string) => void }) {
  // Kept while moving between categories: only opening and closing make a new one.
  return (
    <Show when={settingsPlace() !== null && settings()}>
      <Surface place={settingsPlace() as Place} openUrl={props.openUrl} />
    </Show>
  );
}
