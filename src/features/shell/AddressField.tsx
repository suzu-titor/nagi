import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { Portal } from "solid-js/web";
import { runtime, settings, tabs, workspace } from "../../lib/app-state";
import type { Tab, TabRuntime } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { engineByKeyword, SEARCH, type SearchEngine, searchWith } from "../../lib/prefs/search";
import { holdOverlay, Icon, IconButton, type IconName, play } from "../../ui";
import { zoomed, zoomPage } from "../browser/zoom";
import { searchFieldFor } from "../newtab/search-field";
import { bookmarks } from "./data";
import { ShieldButton } from "./ShieldButton";
import { SiteButton } from "./SiteButton";
import { keysOf } from "./shortcuts";
import { isHttps, isInsecure, isLoopbackHttp, NEW_TAB, siteName } from "./sites";
import {
  completion,
  rankSuggestions,
  type Suggestion,
  type SuggestionKind,
  type SuggestionPage,
} from "./suggestions";
import { arrangement } from "./view";
import { frameState } from "./window-frame";

const KIND_LABEL: Record<SuggestionKind, string> = {
  tab: "Open tab",
  bookmark: "Bookmark",
  pinned: "Pinned",
  shortcut: "Shortcut",
  note: "From a note",
  history: "History",
};

const KIND_ICON: Record<SuggestionKind, IconName> = {
  tab: "browse",
  bookmark: "star",
  pinned: "pin",
  shortcut: "browse",
  note: "notebook",
  history: "history",
};

function SuggestionList(props: {
  id: string;
  anchor: HTMLElement;
  items: Suggestion[];
  active: number;
  onChoose: (item: Suggestion) => void;
}) {
  holdOverlay();
  let root!: HTMLDivElement;
  const [spot, setSpot] = createSignal<{ x: number; y: number; width: number } | null>(null);

  const place = () => {
    const box = props.anchor.getBoundingClientRect();
    const width = Math.min(Math.max(box.width, 240), innerWidth - 16);
    const height = root?.offsetHeight ?? 0;
    setSpot({
      x: Math.max(8, Math.min(box.left, innerWidth - width - 8)),
      y: Math.max(8, Math.min(box.bottom + 6, innerHeight - height - 8)),
      width,
    });
  };

  onMount(() => {
    place();
    addEventListener("resize", place);
    onCleanup(() => removeEventListener("resize", place));
  });
  createEffect(() => {
    props.items;
    props.active;
    queueMicrotask(place);
  });

  return (
    <Portal>
      <div
        ref={root}
        id={props.id}
        class="sh-suggest"
        role="listbox"
        aria-label="Suggestions"
        style={{
          left: `${spot()?.x ?? 0}px`,
          top: `${spot()?.y ?? 0}px`,
          width: `${spot()?.width ?? 0}px`,
        }}
        onMouseDown={(e) => e.preventDefault()}
      >
        <For each={props.items}>
          {(item, i) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the address field owns the keyboard
            <div
              id={`${props.id}-${i()}`}
              class="sh-suggest-row"
              role="option"
              tabIndex={-1}
              aria-selected={i() === props.active}
              onClick={() => props.onChoose(item)}
            >
              <Icon name={KIND_ICON[item.kind]} />
              <span class="sh-suggest-label">{item.title}</span>
              <span class="sh-suggest-detail">{siteName(item.url) || item.url}</span>
              <span class="sh-suggest-kind">{KIND_LABEL[item.kind]}</span>
            </div>
          )}
        </For>
      </div>
    </Portal>
  );
}

/** Shows just the site until you use it, then the whole address. */
export function AddressField(props: {
  tab: Tab | undefined;
  runtime: TabRuntime | undefined;
  bookmarked: boolean;
  /** A new tab was asked for and is not here yet. The field is already that tab's. */
  coming: boolean;
  /** `aside` when it is to open in a tab of its own. */
  onSubmit: (text: string, aside?: boolean) => void;
  onSelectTab: (id: string) => void;
  onToggleBookmark: () => void;
  /** The field on the new tab page, which is this one in another place. */
  page?: boolean;
}) {
  let field!: HTMLDivElement;
  let input!: HTMLInputElement;
  const listId = createUniqueId();
  // A page that has just been kept: the star leaps a little. Another tab's is just there.
  createEffect(
    on([() => props.tab?.id, () => props.bookmarked], ([id, kept], before) => {
      const star =
        before?.[0] === id && !before?.[1] && kept && field.querySelector(".sh-star > *");
      if (star) play(star, [{ scale: "1" }, { scale: "1.35" }, { scale: "1" }], "--t-side");
    }),
  );
  const [editing, setEditing] = createSignal(false);
  const [typed, setTyped] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [highlight, setHighlight] = createSignal(-1);
  const [sources, setSources] = createSignal<SuggestionPage[]>([]);
  const url = () => props.runtime?.url ?? props.tab?.url ?? "";
  const isPage = () => !props.coming && url() !== "" && url() !== NEW_TAB;
  const unsafe = () => {
    const code = props.runtime?.error?.code;
    return isInsecure(url()) || code === "tls" || code === "revoked" || props.runtime?.unverified;
  };
  const full = () => (isPage() ? url() : "");

  const search = () => settings()?.search ?? SEARCH;
  /** The engine a keyword named. Only the words are in the field then. */
  const [engine, setEngine] = createSignal<SearchEngine | null>(null);
  /** The person backed out of a keyword, so what they typed is just words. */
  let plain = false;
  const [visited, setVisited] = createSignal<SuggestionPage[]>([]);
  /** The last key added something. After one that deleted, nothing is put back. */
  let typing = false;
  /** An answer to older typing must not replace a newer one. */
  let asked = 0;

  const matches = createMemo(() => {
    if (!typed() || engine()) return [];
    const from = search().suggest;
    return rankSuggestions(query(), {
      tabs: !from.tabs
        ? []
        : tabs
            .filter((tab) => tab.id !== props.tab?.id)
            .map((tab) => ({
              id: tab.id,
              url: runtime[tab.id]?.url ?? tab.url,
              title: runtime[tab.id]?.title || tab.title,
            })),
      ...(from.bookmarks
        ? {
            bookmarks: bookmarks(),
            pinned: settings()?.pinnedSites,
            shortcuts: settings()?.shortcuts,
            notes: sources(),
          }
        : {}),
      history: from.history ? visited() : [],
    });
  });

  const lookBack = (text: string) => {
    const mine = ++asked;
    const kept = settings()?.privacy.history !== false && search().suggest.history;
    if (!text.trim() || !kept) return void setVisited([]);
    void call("history_suggest", { query: text.trim(), limit: 8 })
      .then((found) => {
        if (mine !== asked) return;
        setVisited(found.map(({ url, title }) => ({ url, title })));
        if (typing && editing()) complete();
      })
      .catch(() => {});
  };

  /** What Enter sends on: a search where a keyword or its refusal says so. */
  const meant = (text: string) => {
    const chosen = engine();
    if (chosen) return searchWith(chosen.url, text);
    const searchUrl = settings()?.searchUrl;
    // Words that start like a keyword, after the person said they were not one.
    if (
      plain &&
      searchUrl &&
      /^\S+\s/.test(text) &&
      engineByKeyword(search(), text.split(/\s/)[0] ?? "")
    )
      return searchWith(searchUrl, text);
    return text;
  };

  /** What the field added by itself, and the address it stands for. */
  let added: { text: string; url: string } | null = null;
  /** Puts the rest of a known address after what was typed, selected, so typing on replaces it. */
  const complete = () => {
    const text = input.value;
    if (engine() || text !== query() || input.selectionStart !== text.length) return;
    const found = completion(text, matches());
    if (!found) return;
    added = { text: text + found.rest, url: found.url };
    input.value = added.text;
    input.setSelectionRange(text.length, added.text.length);
  };

  const leaveKeyword = () => {
    setEngine(null);
    plain = false;
  };
  const open = () => editing() && typed() && matches().length > 0;

  /** Pages this project's notes came from, read once each time the field is used. */
  const loadSources = async () => {
    const workspaceId = workspace()?.id;
    setSources([]);
    if (!workspaceId) return;
    // Suggestions are a convenience, so a failure here only means fewer of them.
    const notes = await call("note_list", { workspaceId, notebookId: null }).catch(() => []);
    if (workspace()?.id !== workspaceId) return;
    setSources(
      notes.flatMap((note) =>
        note.sources.map((source) => ({ url: source.url, title: source.title || note.title })),
      ),
    );
  };

  const closeList = () => {
    setTyped(false);
    setHighlight(-1);
    asked += 1;
    setVisited([]);
  };

  const choose = (item: Suggestion, aside = false) => {
    closeList();
    input.blur();
    if (item.kind === "tab" && item.tabId && !aside) props.onSelectTab(item.tabId);
    else props.onSubmit(item.url, aside);
  };

  /** While the page under this bar has a search field, this one steps back for it. */
  const beside = () =>
    props.page || props.coming || isPage() ? undefined : searchFieldFor(props.tab?.id);
  /** While the new tab page is being changed its field takes nothing, and this one does. */
  const ready = (to: HTMLInputElement | undefined) => (to?.closest("[inert]") ? undefined : to);
  const handOver = (to: HTMLInputElement) => {
    const chosen = engine();
    const words = chosen || (editing() && typed()) ? input.value : "";
    input.blur();
    to.focus();
    const put = (value: string) => {
      to.value = value;
      to.dispatchEvent(new Event("input", { bubbles: true }));
    };
    // A keyword already named is named again first, so the other field shows its engine too.
    if (chosen) put(`${chosen.keyword} `);
    if (words) put(words);
  };
  /** What is selected here, while the field's own menu has the keyboard. */
  let lent: [number, number] | null = null;
  const inMenu = (at: EventTarget | null) => at instanceof Element && !!at.closest(".ui-menu");
  const leave = () => {
    setEditing(false);
    added = null;
    delete input.dataset.go;
    // The field on the new tab page keeps its words, so it keeps their engine too.
    if (!props.page) leaveKeyword();
  };
  /** The keyboard left the window with this field in use: to a page, or to another program. */
  const [away, setAway] = createSignal(false);
  createEffect(() => {
    if (!away() || !frameState().focused) return;
    // The window is in front, so soon after either the field has the keyboard back or a page has it.
    const timer = setTimeout(() => {
      setAway(false);
      if (!document.hasFocus()) leave();
    }, 250);
    onCleanup(() => clearTimeout(timer));
  });
  // A new tab that arrives takes what was already being typed for it.
  createEffect(() => {
    const to = ready(beside());
    if (to) queueMicrotask(() => document.activeElement === input && handOver(to));
  });

  // Follow the page, but never replace what someone is typing.
  createEffect(() => {
    // The field on the new tab page has no page to follow, and keeps its words.
    const shown =
      editing() || props.page ? null : isPage() ? siteName(url()) : beside() ? "New tab" : "";
    if (shown !== null) input.value = shown;
  });
  createEffect((before: string | undefined) => {
    const id = props.coming ? "coming" : props.tab?.id;
    // Text for a tab that has just arrived is already its own.
    if (id !== before && editing() && !(before === "coming" && (typed() || engine()))) {
      leaveKeyword();
      input.value = full();
      input.select();
      setQuery(full());
      closeList();
    }
    return id;
  });
  createEffect(() => {
    if (highlight() >= matches().length) setHighlight(-1);
  });

  return (
    <div
      ref={field}
      class="sh-address"
      data-editing={editing() ? "" : undefined}
      data-loading={props.runtime?.loading ? "" : undefined}
      data-receded={beside() ? "" : undefined}
    >
      <Show when={engine()}>
        {(chosen) => <span class="sh-address-engine">{chosen().name}</span>}
      </Show>
      <span class="sh-address-lead" hidden={!!engine()}>
        <Show when={isPage() && !editing()} fallback={<Icon name="search" size={14} />}>
          <Show
            when={props.runtime?.warning}
            fallback={
              <Show
                when={isHttps(url()) && !props.runtime?.error && !unsafe()}
                fallback={
                  <Show
                    when={isLoopbackHttp(url())}
                    fallback={
                      <Show when={unsafe()} fallback={<Icon name="search" size={14} />}>
                        <SiteButton tab={props.tab} url={url()} connection="open">
                          <span class="sh-insecure">Not secure</span>
                        </SiteButton>
                      </Show>
                    }
                  >
                    <SiteButton tab={props.tab} url={url()} connection="here">
                      <Icon name="computer" size={14} />
                    </SiteButton>
                  </Show>
                }
              >
                <SiteButton tab={props.tab} url={url()} connection="safe">
                  <Icon name="lock" size={14} />
                </SiteButton>
              </Show>
            }
          >
            <span class="sh-warning">Unsafe</span>
          </Show>
        </Show>
      </span>
      <input
        ref={input}
        id={props.page ? undefined : "nagi-address"}
        type="text"
        role="combobox"
        aria-label={
          engine()
            ? `Search ${engine()?.name}`
            : props.page
              ? "Search the web or enter an address"
              : "Address or search"
        }
        aria-autocomplete="both"
        aria-expanded={open()}
        aria-controls={open() ? listId : undefined}
        aria-activedescendant={open() && highlight() >= 0 ? `${listId}-${highlight()}` : undefined}
        placeholder={engine() ? `Search ${engine()?.name}` : "Search or enter an address"}
        spellcheck={false}
        autocomplete="off"
        title={isPage() ? url() : undefined}
        onFocus={() => {
          if (away()) return void setAway(false);
          if (lent) {
            // Back from its own menu, with what was typed and chosen still there.
            input.setSelectionRange(...lent);
            lent = null;
            return;
          }
          const to = ready(beside());
          if (to) return handOver(to);
          setEditing(true);
          if (!props.page) {
            input.value = full();
            input.select();
          }
          setQuery(input.value);
          closeList();
          void loadSources();
        }}
        onBlur={(e) => {
          closeList();
          if (document.activeElement === input) return setAway(true);
          if (!inMenu(e.relatedTarget)) return leave();
          lent = [input.selectionStart ?? 0, input.selectionEnd ?? 0];
          const wait = () => {
            if (!lent) return;
            if (inMenu(document.activeElement)) return void setTimeout(wait, 80);
            lent = null;
            // Closed with a click elsewhere, the field is done with.
            if (document.activeElement !== input) leave();
          };
          setTimeout(wait, 80);
        }}
        onInput={(e) => {
          const text = e.currentTarget.value;
          // Whoever types here has the keyboard here, whatever the window has said meanwhile.
          setAway(false);
          added = null;
          typing = !(e.inputType ?? "").startsWith("delete");
          // From "Paste and go" in the field's menu.
          if (input.dataset.go !== undefined) {
            delete input.dataset.go;
            if (!text.trim()) return;
            input.blur();
            return props.onSubmit(text.trim());
          }
          if (!text) plain = false;
          const word = plain || engine() ? undefined : /^(\S+)\s$/.exec(text)?.[1];
          const named = word ? engineByKeyword(search(), word) : undefined;
          if (named) {
            setEngine(named);
            e.currentTarget.value = "";
            setQuery("");
            closeList();
            return;
          }
          setQuery(text);
          setTyped(true);
          setHighlight(-1);
          if (engine()) return;
          lookBack(text);
          if (typing && !e.isComposing) complete();
        }}
        // The first click selects everything instead of placing the caret.
        onMouseDown={(e) => {
          if (document.activeElement !== input) {
            e.preventDefault();
            input.focus();
          }
        }}
        onKeyDown={(e) => {
          if (e.isComposing) return;
          const chosen = engine();
          if (e.key === "Backspace" && chosen && !input.selectionStart && !input.selectionEnd) {
            // The keyword comes back as ordinary text, the caret right after it.
            e.preventDefault();
            leaveKeyword();
            plain = true;
            input.value = `${chosen.keyword} ${input.value}`;
            input.setSelectionRange(chosen.keyword.length + 1, chosen.keyword.length + 1);
            setQuery(input.value);
          } else if (e.key === "ArrowDown" && open()) {
            e.preventDefault();
            setHighlight((i) => (i + 1) % matches().length);
          } else if (e.key === "ArrowUp" && open()) {
            e.preventDefault();
            setHighlight((i) => (i <= 0 ? matches().length - 1 : i - 1));
          } else if (e.key === "Enter" && input.value.trim()) {
            const picked = highlight() >= 0 ? matches()[highlight()] : undefined;
            if (picked) {
              e.preventDefault();
              choose(picked, e.altKey);
              return;
            }
            const known = added?.text === input.value ? added.url : undefined;
            const text = known ?? meant(input.value.trim());
            input.blur();
            props.onSubmit(text, e.altKey);
          } else if (e.key === "Escape") {
            if (chosen) {
              e.preventDefault();
              leaveKeyword();
              input.value = full();
              input.select();
              setQuery(full());
              closeList();
            } else if (open()) {
              e.preventDefault();
              closeList();
            } else if (input.value === full()) input.blur();
            else {
              // Only the typed text is put back. Escape again leaves the field.
              e.preventDefault();
              input.value = full();
              input.select();
              setQuery(full());
            }
          }
        }}
      />
      <Show when={isPage() && !editing() && zoomed(props.tab?.id)}>
        {(size) => (
          <button
            type="button"
            class="sh-address-zoom"
            aria-label={`Zoomed to ${size()}. Reset zoom`}
            title={`Reset zoom${keysOf("zoomReset") ? ` (${keysOf("zoomReset")})` : ""}`}
            onClick={() => zoomPage("reset", props.tab?.id)}
          >
            {size()}
          </button>
        )}
      </Show>
      <Show when={isPage() && !props.page && !props.runtime?.warning}>
        <ShieldButton
          tabId={props.tab?.id}
          url={url()}
          onReload={() => props.tab && void call("browser_reload", { id: props.tab.id })}
        />
      </Show>
      <Show
        when={isPage() && !props.runtime?.warning && arrangement().toolbar.includes("bookmark")}
        fallback={<span class="sh-address-lead" />}
      >
        <IconButton
          icon="star"
          class="sh-star"
          filled={props.bookmarked}
          label={props.bookmarked ? "Remove bookmark" : "Bookmark this page"}
          onClick={() => props.onToggleBookmark()}
        />
      </Show>
      <Show when={open()}>
        <SuggestionList
          id={listId}
          anchor={field}
          items={matches()}
          active={highlight()}
          onChoose={choose}
        />
      </Show>
    </div>
  );
}
