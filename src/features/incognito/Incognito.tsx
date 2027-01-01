/**
 * The whole interface of an incognito window. It is not the ordinary one with parts left out: it
 * has no project, no session and no conversation, so there is nothing in it that could be kept.
 */
import "./incognito.css";
import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { setSettings } from "../../lib/app-state";
import type { PrivatePage } from "../../lib/commands/windows";
import { onFirstPicture } from "../../lib/first-picture";
import { call, on as hear } from "../../lib/ipc";
import { normalizeSettings } from "../../lib/settings";
import {
  type Command,
  CommandPalette,
  Icon,
  IconButton,
  MenuHost,
  type MenuItem,
  showToast,
  ToastHost,
} from "../../ui";
import { BrowserPane } from "../browser/BrowserPane";
import { attachContextMenu } from "../context-menu";
import type { CategoryId, ViewId } from "../settings/state";
import { CaptionButtons } from "../shell/CaptionButtons";
import { SiteMark } from "../shell/SiteDialog";
import { bindShortcuts, keysOf, runCombo } from "../shell/shortcuts";
import { siteName } from "../shell/sites";
import { movesWindow, pageFullscreen, useWindowFrame } from "../shell/window-frame";
import { Bar } from "./Bar";
import { incognitoItem, newIncognito, newTabMenu } from "./open";
import {
  active,
  changed,
  choose,
  close,
  closed,
  current,
  doOn,
  forget,
  open,
  pages,
  reload,
  reopen,
  setWindow,
  step,
  surface,
} from "./pages";
import { NO_ASSISTANT, Start } from "./Start";
import { useIncognitoTheme } from "./theme";

const nameOf = (page: PrivatePage) =>
  page.url ? (!page.error && page.title) || siteName(page.url) : "New tab";
const closeWindow = () => void call("frame_action", { action: "close" }).catch(() => {});

function Tab(props: { page: PrivatePage }) {
  let row!: HTMLLIElement;
  const chosen = () => active() === props.page.id;
  createEffect(() => {
    if (chosen())
      queueMicrotask(() => row.scrollIntoView?.({ block: "nearest", inline: "nearest" }));
  });
  return (
    <li ref={row} class="sb-row" data-current={chosen() ? "" : undefined}>
      <button
        type="button"
        class="sb-row-main"
        aria-current={chosen() ? "page" : undefined}
        title={nameOf(props.page)}
        onClick={() => choose(props.page.id)}
        onAuxClick={(e) => e.button === 1 && close(props.page.id)}
      >
        <Show when={!props.page.loading} fallback={<span class="sb-loading" aria-hidden="true" />}>
          <Show when={props.page.url} fallback={<Icon name="browse" />}>
            <SiteMark url={props.page.url} title={props.page.title} icon={props.page.icon} />
          </Show>
        </Show>
        <span class="sb-label" dir="auto">
          {nameOf(props.page)}
        </span>
      </button>
      <IconButton
        label={`Close ${nameOf(props.page)}`}
        icon="close"
        size={14}
        onClick={() => close(props.page.id)}
      />
    </li>
  );
}

/** The settings, the history and the bookmarks are Nagi's, so its main window shows them. */
const settingsOutside = (category?: CategoryId, view?: ViewId) =>
  void call("window_hand", { mode: null, task: { kind: "settings", category, view } }).catch(() =>
    showToast("Nagi's own window could not be reached.", { error: true }),
  );

export function Incognito() {
  useIncognitoTheme();
  useWindowFrame();
  let field!: HTMLInputElement;
  const [palette, setPalette] = createSignal(false);
  const type = () => {
    void call("browser_focus_ui").catch(() => {});
    field.focus();
    field.select();
  };
  const onPage = () => !!current()?.url;
  // An empty tab is there to be typed in.
  createEffect(on(active, (id) => id && !onPage() && queueMicrotask(type), { defer: true }));

  /** What the menu and the palette have in common. */
  const tools = () => [
    { label: "Find in page", keys: keysOf("find"), run: () => doOn(active(), { kind: "find" }) },
    { label: "Zoom in", keys: keysOf("zoomIn"), run: () => zoom(1) },
    { label: "Zoom out", keys: keysOf("zoomOut"), run: () => zoom(-1) },
    { label: "Reset zoom", keys: keysOf("zoomReset"), run: () => zoom(0) },
  ];
  const zoom = (by: -1 | 0 | 1) => doOn(active(), { kind: "zoom", step: by });
  const menu = (): MenuItem[] => [
    incognitoItem(),
    {
      label: "Reopen closed tab",
      hint: keysOf("reopenTab"),
      disabled: !closed().length,
      onSelect: reopen,
    },
    "separator",
    ...tools().map(({ label, keys, run }) => ({
      ...{ label, hint: keys, disabled: !onPage(), onSelect: run },
    })),
    "separator",
    { label: "Find a command…", hint: keysOf("palette"), onSelect: () => setPalette(true) },
    { label: "Settings", hint: keysOf("settings"), onSelect: () => settingsOutside() },
    { label: "Close window", onSelect: closeWindow },
  ];
  const commands = (): Command[] => [
    ...pages.map((p) => ({
      ...{ id: p.id, group: "Tabs", label: nameOf(p), detail: siteName(p.url) },
      run: () => choose(p.id),
    })),
    ...[
      { label: "New tab", keys: keysOf("newTab"), run: () => open() },
      { label: "New incognito window", keys: keysOf("incognito"), run: () => newIncognito() },
      { label: "Reopen closed tab", keys: keysOf("reopenTab"), run: reopen },
      ...(onPage() ? tools() : []),
      { label: "Settings", keys: keysOf("settings"), run: () => settingsOutside() },
      { label: "Close window", run: closeWindow },
    ].map((c) => ({ ...c, id: c.label, group: "Actions" })),
  ];

  onMount(() => {
    onCleanup(attachContextMenu((id) => doOn(id, { kind: "focus" })));
    const region = ({ fromPage }: { fromPage: boolean }) =>
      fromPage || !onPage() ? type() : doOn(active(), { kind: "focus" });
    onCleanup(
      bindShortcuts({
        ...{ newTab: () => open(), incognito: () => newIncognito(), address: type },
        ...{ closeTab: () => close(), reopenTab: reopen },
        ...{ nextTab: () => step(1), previousTab: () => step(-1) },
        tabNumber: (n) => {
          const page = n === 9 ? pages.at(-1) : pages[n - 1];
          if (page) choose(page.id);
        },
        reload: () => reload(),
        back: () => doOn(active(), { kind: "back" }),
        forward: () => doOn(active(), { kind: "forward" }),
        find: () => doOn(active(), { kind: "find" }),
        ...{ zoomIn: () => zoom(1), zoomOut: () => zoom(-1), zoomReset: () => zoom(0) },
        ask: () => void showToast(NO_ASSISTANT),
        palette: () => setPalette((shown) => !shown),
        ...{ nextRegion: region, previousRegion: region },
        settings: () => settingsOutside(),
        history: () => settingsOutside("privacy", "history"),
        bookmarks: () => settingsOutside("general", "bookmarks"),
      }),
    );
    const read = async () => setSettings(normalizeSettings(await call("settings_load")));
    const heard = [
      hear("incognito:page", ({ id, change }) => {
        const combo = changed(id, change);
        if (combo) runCombo(combo);
      }),
      hear("incognito:open", open),
      hear("settings:changed", () => void read().catch(() => {})),
    ];
    onCleanup(() => {
      for (const one of heard) void one.then((off) => off());
      forget();
    });
    // The settings say which engine searches. What waits is asked for once it can be heard of.
    void Promise.all([...heard, read().catch(() => {})])
      .then(() => call("incognito_start"))
      .then((start) => {
        setWindow(start.window);
        if (start.open.length) for (const url of start.open) open(url);
        else open();
      })
      .catch(() =>
        showToast("Incognito could not start. Close this window and open another.", {
          error: true,
        }),
      );
    onFirstPicture(() => void call("app_ready"));
  });

  return (
    <div class="in" data-page-fullscreen={pageFullscreen() ? "" : undefined}>
      <header ref={movesWindow} class="in-top">
        <span class="in-mark">
          <Icon name="incognito" />
          Incognito
        </span>
        <nav ref={movesWindow} aria-label="Tabs" class="sh-strip">
          <div class="sh-strip-scroll">
            <ul class="sb-list" aria-label="Tabs" style={{ "--tabs": pages.length }}>
              <For each={pages}>{(page) => <Tab page={page} />}</For>
            </ul>
          </div>
          <IconButton
            icon="plus"
            label="New tab"
            keys={keysOf("newTab")}
            onClick={() => open()}
            onContextMenu={(e) => newTabMenu(e, open)}
          />
        </nav>
        <CaptionButtons />
      </header>
      <Bar
        field={(el) => {
          field = el;
        }}
        menu={menu}
      />
      <main class="sheet in-page">
        <Show when={onPage()} fallback={<Start />}>
          <BrowserPane tabId={active()} surface={surface} />
        </Show>
      </main>
      <MenuHost />
      <ToastHost />
      <CommandPalette
        open={palette()}
        commands={commands()}
        label="Find a tab or a command"
        onClose={() => setPalette(false)}
      />
    </div>
  );
}
