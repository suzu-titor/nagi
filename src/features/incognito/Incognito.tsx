import "./incognito.css";
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { createStore } from "solid-js/store";
import { overlays, setSettings, settings } from "../../lib/app-state";
import type { PrivateAction, PrivatePage } from "../../lib/commands/windows";
import { onFirstPicture } from "../../lib/first-picture";
import { call, on } from "../../lib/ipc";
import { keywordSearch, SEARCH } from "../../lib/prefs/search";
import { normalizeSettings } from "../../lib/settings";
import { CommandPalette, Icon, IconButton, MenuHost, openMenu, ToastHost } from "../../ui";
import { address } from "../browser/tab-actions";
import { attachContextMenu } from "../context-menu";
import { CaptionButtons } from "../shell/CaptionButtons";
import { bindShortcuts, keysOf, runCombo } from "../shell/shortcuts";
import { siteName } from "../shell/sites";
import { movesWindow, useWindowFrame } from "../shell/window-frame";
import { incognitoItem, newIncognito, newTabMenu } from "./open";

const assistant = "The assistant is off because it keeps its own conversations.";

function Welcome() {
  return (
    <article class="private-welcome">
      <Icon name="calm" size={42} />
      <h1>Browsing in incognito</h1>
      <p>
        Nagi won’t save your history or restore these tabs. Incognito windows share cookies and site
        data until you close the last one.
      </p>
      <p>Bookmarks you make and files you download stay on this computer.</p>
      <p>Sites you visit, your employer and your network provider can still see your activity.</p>
      <div>
        <Icon name="agent" />
        {assistant}
      </div>
    </article>
  );
}

export function Incognito() {
  document.documentElement.dataset.theme = "dark";
  useWindowFrame();
  let field!: HTMLInputElement;
  let pane!: HTMLDivElement;
  let serial = 0;
  const closed: string[] = [];
  const [tabs, setTabs] = createStore<PrivatePage[]>([]);
  const [active, setActive] = createSignal(0);
  const current = () => tabs.find((t) => t.id === active());
  const [editing, setEditing] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal("");
  const [palette, setPalette] = createSignal(false);
  const [saved, setSaved] = createSignal<string[]>([]);
  let timer: ReturnType<typeof setTimeout>;
  const say = (message: string) => {
    clearTimeout(timer);
    setNotice(message);
    timer = setTimeout(() => setNotice(""), 4500);
  };
  // Keep create, navigate, visibility changes and close in order across native threads.
  let pending = Promise.resolve();
  const page = (id: number, action: PrivateAction) => {
    pending = pending
      .then(async () => {
        await call("incognito_page", { id, action });
      })
      .catch(() => say("Couldn’t open this private page. Try again or update WebView2."));
  };
  const focus = () => {
    field.focus();
    field.select();
  };
  const choose = (id: number) => {
    setEditing(null);
    setActive(id);
    if (!current()?.url) {
      void call("browser_focus_ui").catch(() => {});
      queueMicrotask(focus);
    }
  };
  const add = (url = "") => {
    const id = ++serial;
    page(id, { kind: "create" });
    setTabs(tabs.length, { id, url, title: "", back: false, forward: false, loading: !!url });
    choose(id);
    if (url) page(id, { kind: "navigate", url });
  };
  const close = (id: number) => {
    const at = tabs.findIndex((t) => t.id === id);
    const tab = tabs[at];
    if (!tab) return;
    if (tabs.length === 1) {
      void call("frame_action", { action: "close" });
      return;
    }
    if (tab.url) {
      closed.push(tab.url);
      if (closed.length > 30) closed.shift();
    }
    if (id === active()) choose((tabs[at + 1] ?? tabs[at - 1]).id);
    setTabs(tabs.filter((t) => t.id !== id));
    page(id, { kind: "close" });
  };
  const reopen = () => {
    const url = closed.pop();
    if (url) add(url);
    else say("There are no closed tabs in this window.");
  };
  const cycle = (by: number) => {
    const i = tabs.findIndex((t) => t.id === active());
    const next = tabs[(i + by + tabs.length) % tabs.length];
    if (next) choose(next.id);
  };
  const go = () => {
    const text = field.value;
    try {
      const url =
        keywordSearch(settings()?.search ?? SEARCH, text) ??
        address(text, settings()?.searchUrl ?? "https://duckduckgo.com/?q=%s");
      if (!url || !current()) return;
      const id = active();
      setEditing(null);
      setTabs((t) => t.id === id, { url, title: "", loading: true });
      page(id, { kind: "navigate", url });
      page(id, { kind: "focus" });
      field.blur();
    } catch {
      say("Enter a web address starting with http or https.");
    }
  };
  const bookmark = async () => {
    const tab = current();
    if (!tab?.url || saved().includes(tab.url)) return;
    const { url, title } = tab;
    try {
      await call("bookmark_add", { workspaceId: null, url, title: title || siteName(url) });
      setSaved((old) => [...old, url]);
      say("Bookmark saved.");
    } catch {
      say("Couldn’t save this bookmark. Try again.");
    }
  };
  const visible = createMemo(() => (current()?.url && !overlays() ? active() : 0));
  createEffect(() => {
    const id = visible();
    if (!id) return;
    const resize = () => {
      const { x, y, width, height } = pane.getBoundingClientRect();
      if (width > 0 && height > 0)
        page(id, { kind: "show", bounds: { x, y, width, height, scale: devicePixelRatio } });
    };
    const observer = new ResizeObserver(resize);
    resize();
    observer.observe(pane);
    window.addEventListener("resize", resize);
    onCleanup(() => {
      window.removeEventListener("resize", resize);
      observer.disconnect();
      page(id, { kind: "hide" });
    });
  });
  const commands = () => [
    { id: "new", group: "Tabs", label: "New tab", keys: keysOf("newTab"), run: () => add() },
    {
      id: "incognito",
      group: "Window",
      label: "New incognito window",
      keys: keysOf("incognito"),
      run: () => newIncognito(),
    },
    {
      id: "reopen",
      group: "Tabs",
      label: "Reopen closed tab",
      keys: keysOf("reopenTab"),
      run: reopen,
    },
  ];
  const menu = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    openMenu(
      e.currentTarget,
      "Incognito",
      [
        incognitoItem(),
        {
          label: "Reopen closed tab",
          disabled: !closed.length,
          hint: keysOf("reopenTab"),
          onSelect: reopen,
        },
        { label: "Search commands", hint: keysOf("palette"), onSelect: () => setPalette(true) },
        "separator",
        { label: "Close window", onSelect: () => void call("frame_action", { action: "close" }) },
      ],
      "end",
    );
  onMount(() => {
    onCleanup(attachContextMenu());
    onCleanup(
      bindShortcuts({
        newTab: () => add(),
        incognito: () => newIncognito(),
        address: focus,
        closeTab: () => close(active()),
        reopenTab: reopen,
        nextTab: () => cycle(1),
        previousTab: () => cycle(-1),
        tabNumber: (n) => {
          const tab = n === 9 ? tabs.at(-1) : tabs[n - 1];
          if (tab) choose(tab.id);
        },
        reload: () => {
          if (current()?.url) page(active(), { kind: "reload" });
        },
        back: () => {
          if (current()?.back) page(active(), { kind: "back" });
        },
        forward: () => {
          if (current()?.forward) page(active(), { kind: "forward" });
        },
        ask: () => say(assistant),
        palette: () => setPalette((v) => !v),
        nextRegion: ({ fromPage }) => (fromPage ? focus() : page(active(), { kind: "focus" })),
        previousRegion: ({ fromPage }) => (fromPage ? focus() : page(active(), { kind: "focus" })),
      }),
    );
    const listen = on("incognito:page", ({ id, change }) => {
      if (!tabs.some((t) => t.id === id)) return;
      if (change.close) close(id);
      else if (change.popup) {
        if (id === active()) add(change.popup);
      } else if (change.combo) {
        if (id === active()) runCombo(change.combo);
      } else setTabs((t) => t.id === id, change);
    });
    const readSettings = async () => setSettings(normalizeSettings(await call("settings_load")));
    const prefs = on("settings:changed", () => void readSettings());
    onCleanup(() => {
      clearTimeout(timer);
      void listen.then((off) => off());
      void prefs.then((off) => off());
    });
    void Promise.all([listen, call("incognito_start"), readSettings().catch(() => {})])
      .then(([, url]) => add(url ?? ""))
      .catch(() => say("Couldn’t start incognito. Close this window and try again."));
    onFirstPicture(() => void call("app_ready"));
  });
  return (
    <div class="private-window">
      <header ref={movesWindow} class="private-top">
        <span>
          <Icon name="lock" />
          Incognito
        </span>
        <CaptionButtons />
      </header>
      <nav aria-label="Tabs" class="private-strip">
        <ul>
          <For each={tabs}>
            {(tab) => {
              let item!: HTMLLIElement;
              createEffect(() => {
                if (active() === tab.id)
                  queueMicrotask(() =>
                    item.scrollIntoView?.({ block: "nearest", inline: "nearest" }),
                  );
              });
              const title = () => (tab.url ? tab.title || siteName(tab.url) : "New tab");
              return (
                <li ref={item} data-current={active() === tab.id ? "" : undefined}>
                  <button
                    type="button"
                    aria-current={active() === tab.id ? "page" : undefined}
                    title={title()}
                    onClick={() => choose(tab.id)}
                    onAuxClick={(e) => {
                      if (e.button === 1) close(tab.id);
                    }}
                  >
                    {title()}
                  </button>
                  <IconButton
                    label="Close tab"
                    icon="close"
                    size={14}
                    onClick={() => close(tab.id)}
                  />
                </li>
              );
            }}
          </For>
        </ul>
        <IconButton
          icon="plus"
          label="New tab"
          keys={keysOf("newTab")}
          onClick={() => add()}
          onContextMenu={(e) => newTabMenu(e, () => add())}
        />
      </nav>
      <div class="private-tools">
        <IconButton
          icon="back"
          label="Back"
          disabled={!current()?.back}
          onClick={() => page(active(), { kind: "back" })}
        />
        <IconButton
          icon="forward"
          label="Forward"
          disabled={!current()?.forward}
          onClick={() => page(active(), { kind: "forward" })}
        />
        <IconButton
          icon={current()?.loading ? "close" : "reload"}
          label={current()?.loading ? "Stop loading" : "Reload"}
          disabled={!current()?.url}
          onClick={() => page(active(), { kind: current()?.loading ? "stop" : "reload" })}
        />
        <div class="private-address">
          <input
            ref={field}
            aria-label="Address"
            placeholder="Search or enter an address"
            autocomplete="off"
            spellcheck={false}
            value={editing() ?? current()?.url ?? ""}
            onFocus={(e) => e.currentTarget.select()}
            onInput={(e) => setEditing(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.isComposing) return;
              if (e.key === "Enter") go();
              else if (e.key === "Escape") {
                setEditing(null);
                field.select();
              }
            }}
          />
          <Show when={current()?.url}>
            <IconButton
              label="Save bookmark"
              icon="star"
              filled={saved().includes(current()?.url ?? "")}
              onClick={() => void bookmark()}
            />
          </Show>
        </div>
        <IconButton icon="agent" label={assistant} onClick={() => say(assistant)} />
        <IconButton icon="more" label="More" aria-haspopup="menu" onClick={menu} />
      </div>
      <Show when={notice()}>
        <div role="status" class="private-status">
          {notice()}
        </div>
      </Show>
      <main ref={pane}>
        <Show when={!current()?.url}>
          <Welcome />
        </Show>
      </main>
      <MenuHost />
      <ToastHost />
      <CommandPalette
        open={palette()}
        commands={commands()}
        label="Search commands"
        onClose={() => setPalette(false)}
      />
    </div>
  );
}
