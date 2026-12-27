import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { createEffect, createSignal, For, onCleanup, onMount, Show, on as track } from "solid-js";
import { createStore } from "solid-js/store";
import { session, workspace } from "../../lib/app-state";
import { call, on } from "../../lib/ipc";
import { isAway } from "../../lib/windows";
import { Icon, IconButton, showToast } from "../../ui";
import { reducedMotion } from "../../ui/motion";
import { addContext, conversation, focusComposer } from "../conversation";
import { addDevServer, frameOf, pendingScript, setPendingScript } from "../shell/tools";
import { painted } from "../themes/appearance";

const stopAll = (stops: (() => void)[]) => {
  for (const stop of stops) stop();
};

interface TermTab {
  key: string;
  id: string | null;
  title: string;
  fresh: boolean;
  command: string | null;
}

interface SearchHit {
  line: number;
  col: number;
  len: number;
}

let seq = 1;
const makeKey = () => `term-${seq++}`;

function searchBuffer(term: Terminal, needle: string): SearchHit[] {
  const q = needle.trim().toLowerCase();
  if (!q) return [];
  const buf = term.buffer.active;
  const hits: SearchHit[] = [];
  for (let row = 0; row < buf.length; row++) {
    const line = buf.getLine(row)?.translateToString(true);
    if (!line) continue;
    const lower = line.toLowerCase();
    let from = 0;
    while (from < lower.length) {
      const idx = lower.indexOf(q, from);
      if (idx < 0) break;
      hits.push({ line: row, col: idx, len: q.length });
      from = idx + q.length;
      if (hits.length >= 500) return hits;
    }
  }
  return hits;
}

/** One interactive xterm instance bound to one backend PTY session. */
function ShellSlot(props: {
  workspaceId: string;
  thread: string;
  tab: TermTab;
  active: boolean;
  onBound: (id: string, title: string) => void;
  onFocus: () => void;
  onRegister: (api: {
    find: (query: string) => SearchHit[];
    selectHit: (hit: SearchHit) => void;
    selection: () => string;
    focus: () => void;
    closePty: () => void;
  }) => void;
}) {
  let host!: HTMLDivElement;
  const [ended, setEnded] = createSignal<string | null>(null);
  const term = new Terminal({
    // Prompts are often coloured for dark backgrounds only.
    minimumContrastRatio: 4.5,
    fontFamily: '"JetBrains Mono Variable", Consolas, monospace',
    fontSize: 13,
    cursorBlink: !reducedMotion(),
    scrollback: 5000,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  let id: string | undefined = props.tab.id ?? undefined;
  let gone = false;
  let closing = false;
  const early: { id: string; data: string; at: number }[] = [];
  let again = false;

  const colours = () => {
    const css = getComputedStyle(document.documentElement);
    const get = (name: string) => css.getPropertyValue(name).trim();
    term.options.theme = {
      background: get("--surface"),
      foreground: get("--ink"),
      cursor: get("--ink"),
      selectionBackground: get("--selection"),
    };
    term.options.cursorBlink = !reducedMotion();
    const size = Math.round(13 * (Number(get("--text-scale")) || 1));
    if (size === term.options.fontSize) return;
    term.options.fontSize = size;
    if (host.clientHeight > 0) fit.fit();
  };

  const start = async (forceFresh = false) => {
    setEnded(null);
    try {
      const opened = await call("terminal_open", {
        workspaceId: props.workspaceId,
        threadId: props.thread || null,
        id: forceFresh ? null : (id ?? props.tab.id),
        fresh: forceFresh || props.tab.fresh,
        title: props.tab.title,
        command: forceFresh ? null : props.tab.command,
        cols: term.cols,
        rows: term.rows,
      });
      if (gone) return;
      id = opened.id;
      props.onBound(opened.id, opened.title || props.tab.title);
      for (const u of opened.servers ?? []) addDevServer(opened.id, u);
      if (opened.text) {
        again = true;
        term.reset();
        term.write(opened.text, () => {
          again = false;
        });
      }
      for (const e of early.splice(0)) {
        if (e.id === id && e.at > opened.at) term.write(e.data);
      }
      void call("terminal_resize", { id, cols: term.cols, rows: term.rows }).catch(() => {});
    } catch (e) {
      setEnded(e instanceof Error ? e.message : String(e));
    }
  };

  onMount(async () => {
    props.onRegister({
      find: (q) => searchBuffer(term, q),
      selectHit: (hit) => {
        term.scrollToLine(Math.max(0, hit.line - Math.floor(term.rows / 2)));
        term.select(hit.col, hit.line, hit.len);
      },
      selection: () => term.getSelection(),
      focus: () => term.focus(),
      closePty: () => {
        closing = true;
        if (id) {
          const target = id;
          id = undefined;
          void call("terminal_close", { id: target }).catch(() => {});
        }
      },
    });
    const stops = await Promise.all([
      on("terminal:data", (e) => {
        if (e.id === id) term.write(e.data);
        else if (!id && !isAway("build")) early.push(e);
      }),
      on("terminal:taken", (e) => {
        if (e.id !== id) return;
        id = undefined;
        term.reset();
      }),
      on("terminal:exit", (e) => {
        if (e.id !== id) return;
        id = undefined;
        setEnded("The terminal ended.");
      }),
    ]);
    if (gone) return stopAll(stops);
    release = () => stopAll(stops);
    colours();
    term.open(host);
    fit.fit();
    const URL_RE = /https?:\/\/[^\s"'<>)\]]+/g;
    term.registerLinkProvider({
      provideLinks(lineNumber, callback) {
        const line = term.buffer.active.getLine(lineNumber - 1)?.translateToString(true);
        if (!line) return callback(undefined);
        const links: {
          range: { start: { x: number; y: number }; end: { x: number; y: number } };
          text: string;
          activate: (_ev: MouseEvent, text: string) => void;
        }[] = [];
        for (const match of line.matchAll(URL_RE)) {
          const text = match[0].replace(/[.,;:]+$/, "");
          const start = (match.index ?? 0) + 1;
          links.push({
            range: {
              start: { x: start, y: lineNumber },
              end: { x: start + text.length - 1, y: lineNumber },
            },
            text,
            activate: (_ev, url) => {
              window.dispatchEvent(new CustomEvent("nagi:build-open-url", { detail: { url } }));
            },
          });
        }
        callback(links.length > 0 ? links : undefined);
      },
    });
    term.onData((data) => {
      if (id && !again) void call("terminal_write", { id, data }).catch(() => {});
    });
    term.onResize((s) => id && void call("terminal_resize", { id, ...s }).catch(() => {}));
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => host.clientHeight > 0 && fit.fit());
    });
    observer.observe(host);
    onGone = () => observer.disconnect();
    await start();
  });

  let release = () => {};
  let onGone = () => {};
  createEffect(
    track(
      () => painted(),
      () => requestAnimationFrame(colours),
    ),
  );
  onCleanup(() => {
    gone = true;
    release();
    onGone();
    if (closing && id) void call("terminal_close", { id }).catch(() => {});
    term.dispose();
  });

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: tracks which split terminal slot has focus
    <div
      class="bf-term-slot"
      data-active={props.active ? "" : undefined}
      onFocusIn={props.onFocus}
      onMouseDown={props.onFocus}
    >
      <Show when={ended()}>
        <div class="build-notice" role="status">
          <span>{ended()}</span>
          <button type="button" class="build-link" onClick={() => void start(true)}>
            Start a new one
          </button>
        </div>
      </Show>
      <div ref={host} class="build-terminal" />
    </div>
  );
}

/**
 * The terminals of one conversation, with splits, scrollback find, project script launches, and
 * add-to-chat. It stays as it is while another conversation is in front.
 */
function TerminalHost(props: { workspaceId: string; thread: string; shown: boolean }) {
  const [tabs, setTabs] = createSignal<TermTab[]>([]);
  const [activeKey, setActiveKey] = createSignal("");
  const [splitKey, setSplitKey] = createSignal<string | null>(null);
  const [splitDir, setSplitDir] = createSignal<"horizontal" | "vertical">("horizontal");
  const [finding, setFinding] = createSignal(false);
  const [findQuery, setFindQuery] = createSignal("");
  const [hits, setHits] = createSignal<SearchHit[]>([]);
  const [hitIdx, setHitIdx] = createSignal(0);
  let findInput: HTMLInputElement | undefined;

  const apis = new Map<
    string,
    {
      find: (query: string) => SearchHit[];
      selectHit: (hit: SearchHit) => void;
      selection: () => string;
      focus: () => void;
      closePty: () => void;
    }
  >();

  // Pick up what already runs for this conversation, or start the first one.
  onMount(async () => {
    const thread = props.thread || null;
    const running = await call("terminal_list", {
      ...{ workspaceId: props.workspaceId, threadId: thread },
    }).catch(() => null);
    const known: TermTab[] = (running ?? []).map(({ id, title }) => ({
      ...{ key: makeKey(), id, title, fresh: false, command: null },
    }));
    // A script may have been started meanwhile, and then nothing else is needed.
    if (!known.length && !tabs().length) {
      known.push({ key: makeKey(), id: null, title: "Terminal 1", fresh: false, command: null });
    }
    setTabs((now) => [...known, ...now]);
    if (!activeKey()) setActiveKey(tabs()[0]?.key ?? "");
  });

  const addTab = (opts?: {
    title?: string;
    command?: string | null;
    split?: "horizontal" | "vertical";
  }) => {
    const next: TermTab = {
      key: makeKey(),
      id: null,
      title: opts?.title || `Terminal ${tabs().length + 1}`,
      fresh: true,
      command: opts?.command ?? null,
    };
    setTabs((prev) => [...prev, next]);
    if (opts?.split) {
      setSplitDir(opts.split);
      setSplitKey(next.key);
    } else {
      setActiveKey(next.key);
    }
    return next;
  };

  const closeTab = (key: string) => {
    apis.get(key)?.closePty();
    apis.delete(key);
    const prev = tabs();
    const rest = prev.filter((t) => t.key !== key);
    if (rest.length === 0) {
      const fresh: TermTab = {
        key: makeKey(),
        id: null,
        title: "Terminal 1",
        fresh: true,
        command: null,
      };
      setTabs([fresh]);
      setActiveKey(fresh.key);
      setSplitKey(null);
      return;
    }
    setTabs(rest);
    if (splitKey() === key) setSplitKey(null);
    if (activeKey() === key) setActiveKey(rest[0]?.key ?? "");
  };

  const cycleTab = (delta: number) => {
    const list = tabs();
    if (list.length < 2) return;
    const idx = list.findIndex((t) => t.key === activeKey());
    const next = list[(idx + delta + list.length) % list.length];
    if (next) {
      setActiveKey(next.key);
      apis.get(next.key)?.focus();
    }
  };

  // Launch a project script requested from DetailsCard or ScriptsDialog.
  createEffect(
    track([() => props.shown, pendingScript], ([shown, script]) => {
      if (!shown || !script) return;
      setPendingScript(null);
      addTab({ title: script.name, command: script.command });
      if (script.url) addDevServer(`script-${script.nonce}`, script.url);
    }),
  );

  const runFind = (q: string) => {
    setFindQuery(q);
    const api = apis.get(activeKey());
    if (!api || !q.trim()) {
      setHits([]);
      setHitIdx(0);
      return;
    }
    const found = api.find(q);
    setHits(found);
    if (found.length > 0) {
      const idx = found.length - 1;
      setHitIdx(idx);
      const hit = found[idx];
      if (hit) api.selectHit(hit);
    } else {
      setHitIdx(0);
    }
  };

  const stepFind = (delta: number) => {
    const list = hits();
    if (!list.length) return;
    const next = (hitIdx() + delta + list.length) % list.length;
    setHitIdx(next);
    const hit = list[next];
    if (hit) apis.get(activeKey())?.selectHit(hit);
  };

  const addSelectionToChat = () => {
    const text = apis.get(activeKey())?.selection()?.trim();
    if (!text) {
      showToast("Select text in the terminal first.");
      return;
    }
    addContext({
      kind: "file",
      id: `term-${Date.now()}`,
      title: "Terminal output",
      path: "terminal",
      content: text,
    });
    focusComposer();
    showToast("Added terminal output to the message.");
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!e.ctrlKey || e.metaKey) return;
    const k = e.key.toLowerCase();
    if (k === "f" && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      setFinding(true);
      requestAnimationFrame(() => {
        findInput?.focus();
        findInput?.select();
      });
    } else if (k === "d" && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      addTab({ split: e.shiftKey ? "vertical" : "horizontal" });
    } else if (k === "n" && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      addTab();
    } else if (k === "w" && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      closeTab(activeKey());
    } else if (e.altKey && (e.code === "BracketLeft" || e.code === "BracketRight")) {
      e.preventDefault();
      e.stopPropagation();
      cycleTab(e.code === "BracketLeft" ? -1 : 1);
    }
  };

  const visibleKeys = () => {
    const list = tabs();
    const primary = list.find((t) => t.key === activeKey()) ?? list[0];
    const secondary = splitKey()
      ? list.find((t) => t.key === splitKey() && t.key !== primary?.key)
      : undefined;
    return [primary?.key, secondary?.key].filter((k): k is string => !!k);
  };
  const tabByKey = (key: string) => tabs().find((t) => t.key === key);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: terminal-scoped keyboard chords
    <div class="bf-term" onKeyDown={onKeyDown}>
      <header class="bf-term-bar">
        <div class="bf-term-tabs" role="tablist" aria-label="Terminals">
          <For each={tabs()}>
            {(tab) => (
              <div
                class="bf-term-tab"
                data-active={tab.key === activeKey() || tab.key === splitKey() ? "" : undefined}
              >
                <button
                  type="button"
                  role="tab"
                  class="bf-term-tab-btn"
                  aria-selected={tab.key === activeKey()}
                  onClick={() => {
                    setActiveKey(tab.key);
                    apis.get(tab.key)?.focus();
                  }}
                >
                  <Icon name="terminal" size={12} />
                  <span>{tab.title}</span>
                </button>
                <Show when={tabs().length > 1}>
                  <button
                    type="button"
                    class="bf-tab-x"
                    aria-label={`Close ${tab.title}`}
                    onClick={() => closeTab(tab.key)}
                  >
                    <Icon name="close" size={10} />
                  </button>
                </Show>
              </div>
            )}
          </For>
        </div>
        <div class="bf-term-actions">
          <IconButton
            icon="agent"
            label="Add terminal selection to chat"
            onClick={addSelectionToChat}
          />
          <IconButton
            icon="search"
            label="Find in terminal"
            keys="Ctrl+F"
            aria-pressed={finding()}
            onClick={() => {
              setFinding((v) => !v);
              requestAnimationFrame(() => findInput?.focus());
            }}
          />
          <IconButton
            icon="split"
            label="Split terminal right"
            keys="Ctrl+D"
            onClick={() => addTab({ split: "horizontal" })}
          />
          <IconButton
            icon="splitDown"
            label="Split terminal down"
            keys="Ctrl+Shift+D"
            onClick={() => addTab({ split: "vertical" })}
          />
          <IconButton icon="plus" label="New terminal" keys="Ctrl+N" onClick={() => addTab()} />
          <IconButton
            icon="trash"
            label="Close terminal"
            keys="Ctrl+W"
            onClick={() => closeTab(activeKey())}
          />
        </div>
      </header>

      <Show when={finding()}>
        <search class="bf-term-find" aria-label="Find in terminal">
          <input
            ref={findInput}
            type="text"
            aria-label="Find in scrollback"
            placeholder="Find in terminal…"
            value={findQuery()}
            onInput={(e) => runFind(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setFinding(false);
                apis.get(activeKey())?.focus();
              } else if (e.key === "Enter") {
                e.preventDefault();
                stepFind(e.shiftKey ? -1 : 1);
              }
            }}
          />
          <span class="bf-term-find-count">
            {hits().length
              ? `${hitIdx() + 1} of ${hits().length}`
              : findQuery().trim()
                ? "0 of 0"
                : ""}
          </span>
          <IconButton icon="up" label="Previous match" onClick={() => stepFind(-1)} />
          <IconButton icon="down" label="Next match" onClick={() => stepFind(1)} />
          <IconButton
            icon="close"
            label="Close find"
            onClick={() => {
              setFinding(false);
              apis.get(activeKey())?.focus();
            }}
          />
        </search>
      </Show>

      <div class="bf-term-panes" data-dir={splitDir()}>
        <For each={visibleKeys()}>
          {(key) => {
            const initial = tabByKey(key);
            if (!initial) return null;
            return (
              <ShellSlot
                workspaceId={props.workspaceId}
                thread={props.thread}
                tab={initial}
                active={key === activeKey()}
                onBound={(boundId, title) => {
                  setTabs((prev) =>
                    prev.map((t) =>
                      t.key === key && (t.id !== boundId || t.title !== title)
                        ? { ...t, id: boundId, title }
                        : t,
                    ),
                  );
                }}
                onFocus={() => setActiveKey(key)}
                onRegister={(api) => apis.set(key, api)}
              />
            );
          }}
        </For>
      </div>
    </div>
  );
}

/** So many conversations keep their terminals drawn. The others are drawn anew from the core. */
const MAX_DRAWN = 8;

/** The conversation Build is on, "" for a new one, and null while that is not known. */
function buildThread(): string | null {
  const open = conversation.open?.thread;
  if (isAway("build") || conversation.mode !== "build") return null;
  if (open) return open.workspaceId === workspace()?.id ? open.id : null;
  return session.talks.build.threadId ? null : "";
}

export function TerminalPane() {
  // Each conversation has terminals of its own, which start in the folder it works in.
  const [hosts, setHosts] = createStore<{ workspaceId: string; thread: string }[]>([]);
  const [front, setFront] = createSignal<string | null>(null);
  const wanted = () => {
    const frame = frameOf();
    return frame.terminalOpen || (frame.panelOpen && frame.tabs.some((t) => t.tool === "terminal"));
  };
  createEffect(
    track(
      [() => workspace()?.path && workspace()?.id, () => isAway("build"), buildThread, wanted],
      ([id, away, thread, show]) => {
        if (!id || away) return void setHosts([]);
        if (hosts.some((h) => h.workspaceId !== id)) setHosts([]);
        if (thread === null) return;
        const begun = thread && front() === "" && !conversation.open?.runs.length;
        const loose = hosts.findIndex((h) => h.thread === "");
        if (begun && loose >= 0 && !hosts.some((h) => h.thread === thread)) {
          // The first words made a conversation of it, and its terminals go along.
          void call("terminal_adopt", { workspaceId: id, threadId: thread }).catch(() => {});
          setHosts(loose, "thread", thread);
        }
        setFront(thread);
        if (!show || hosts.some((h) => h.thread === thread)) return;
        setHosts((all) => [...all.slice(-(MAX_DRAWN - 1)), { workspaceId: id, thread }]);
      },
    ),
  );
  return (
    <section class="build-fill" aria-label="Terminal">
      <For each={hosts}>
        {(host) => (
          <div class="build-fill" hidden={host.thread !== front()}>
            <TerminalHost
              workspaceId={host.workspaceId}
              thread={host.thread}
              shown={host.thread === front()}
            />
          </div>
        )}
      </For>
    </section>
  );
}
