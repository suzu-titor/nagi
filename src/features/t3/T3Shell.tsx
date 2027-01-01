import {
  type Component,
  createEffect,
  createRenderEffect,
  createSignal,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import { saveSession, session, workspace } from "../../lib/app-state";
import { call, on as listen } from "../../lib/ipc";
import { sidebarSide } from "../../lib/prefs/frame";
import { isAway, isMain } from "../../lib/windows";
import { Button, type MenuItem, openMenu, Splitter } from "../../ui";
import { apps, setShown } from "../apps";
import { BrowserPane, isUp, type Surface } from "../browser";
import { handoffs } from "../handoff/state";
import { startingBuild } from "../handoff/words";
import { BrowserView } from "../shell/BrowserView";
import type { ShellController } from "../shell/controller";
import { patchPanels } from "../shell/data";
import { LAYOUTS } from "../shell/layouts";
import { noteItem } from "../shell/NoteButton";
import { goToLayout } from "../shell/navigate";
import { pageTools } from "../shell/page-tools";
import { NARROW } from "../shell/panels";
import { useSize } from "../shell/parts";
import { leftMeanwhile, OPEN_AFTER_RAIL, watchRim } from "../shell/rim";
import { keysOf } from "../shell/shortcuts";
import { NEW_TAB } from "../shell/sites";
import { TabStrip } from "../shell/TabStrip";
import type { Bar } from "../shell/Toolbar";
import {
  arrangement,
  barRoom,
  fitsBeside,
  focusedTabId,
  listOut,
  pageBeside,
  pictureFits,
  setListOut,
  standsAt,
} from "../shell/view";
import { pageFullscreen } from "../shell/window-frame";
import { isBrowsing } from "../shell/workspaces";
import { painted } from "../themes";
import { userMenu } from "../users/state";
import { liftFromBuild } from "../windows/from-build";
import { ModeSwitch, modeItems } from "../windows/ModeSwitch";
import { listWidth } from "./look";
import {
  ensureRunning,
  isNewTo,
  isWaiting,
  newThread,
  notSent,
  openThread,
  status,
  threadsOf,
  viewLate,
  viewReady,
} from "./state";
import "./t3.css";

const failed = () => status().state === "failed";
/** What Build's page wears now. A picture of it in other colours would be wrong. */
const worn = () => {
  painted();
  return (
    document.getElementById("nagi-look")?.textContent ?? document.documentElement.dataset.theme
  );
};

/** The name the core and the window's frame know the page of Build by. */
const VIEW = "build-view";

/** Has Build's list there or not from the start, as the sidebar was. Once for each time it comes. */
let settled = false;
/** How much of the list is the switch and the room around it. */
const SWITCH = 50;
async function settleList(): Promise<void> {
  const out = listOut();
  if (out === null || settled || !arrangement().compact) return;
  settled = true;
  await call("t3_peek", { out, now: true }).catch(() => {});
}

const PAGE: Surface = {
  show: async (_, bounds, under) => {
    // Before anything of it is seen. One that is still loading is asked for again.
    if (viewReady()) await settleList();
    return call("t3_show", { bounds, under });
  },
  move: (_, bounds) => call("t3_bounds", { bounds }),
  hide: () => call("t3_hide"),
  snapshot: async () => (viewReady() ? call("t3_snapshot") : null),
  keepsake: async () => (viewReady() ? call("t3_keepsake") : null),
  // Coming here in another project or theme, a picture of the last one would be wrong.
  scene: () => `${workspace()?.id} ${worn()}`,
  fits: pictureFits,
  fades: true,
  lingers: 20_000,
  reload: () => call("t3_reload"),
  page: () => ({ url: "", ready: viewReady(), drawn: viewReady() }),
};

/** Until the person moves the line between the two. */
const UNMOVED = 0.5;
/** Below this Build has no room for its list of conversations, with the switch of modes in it. */
const WITH_LIST = 780;
/** How much of the width Build keeps while a page stands next to it. */
const SHARES = [0.35, 0.7] as const;

/** Build: the page of the service in `src-tauri/src/t3`, under a bar of Nagi's own. */
export function T3Shell(props: {
  shell: ShellController;
  /** What shows a tab, for the page next to Build. */
  pane: Component<{ tabId: string }>;
  shown: boolean;
}) {
  let root!: HTMLDivElement;
  let row!: HTMLDivElement;
  const size = useSize(() => root);
  const [asked, setAsked] = createSignal(false);
  const start = () => {
    setAsked(true);
    // What went wrong is in the status, which the pane shows.
    void ensureRunning().catch(() => {});
  };
  createEffect(() => {
    if (props.shown && !asked()) start();
  });
  createEffect(() => {
    const here = workspace();
    if (!props.shown || status().state !== "ready" || !here?.path || !here.trusted) return;
    // One that was asked for a moment ago is on its way, and is what the person comes to see.
    if (handoffs.some((h) => h.workspaceId === here.id && startingBuild(h))) return;
    if (!isNewTo(here.id)) return;
    const [latest] = threadsOf(here.id)
      .filter((one) => !one.settled && (one.unread || one.state === "working" || isWaiting(one)))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    // Build has begun it, though its list does not tell of it yet.
    const begun = handoffs.findLast(
      (h) => h.kind === "build" && h.state === "working" && h.workspaceId === here.id,
    )?.detail.serviceId;
    const id = latest?.id ?? begun;
    void (id ? openThread(id) : newThread(here.id)).catch(() => notSent(here.id));
  });

  // The page has a keyboard of its own, so coming here hands it over.
  onMount(() => {
    const focus = () => {
      if (props.shown && viewReady()) void call("t3_focus").catch(() => {});
    };
    addEventListener("nagi:focus-build", focus);
    onCleanup(() => removeEventListener("nagi:focus-build", focus));
  });
  createEffect(() => {
    if (!props.shown || !viewReady()) return;
    const at = document.activeElement;
    // A button of the bar only led here, through its menu.
    if (at === document.body || at?.closest(".sh-toolbar button"))
      void call("t3_focus").catch(() => {});
  });

  const more = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const items: MenuItem[] = [
      {
        label: "Search commands",
        icon: "search",
        hint: keysOf("palette"),
        onSelect: () => props.shell.setPalette(true),
      },
      noteItem(),
      ...pageTools(props.shell.url() === NEW_TAB ? null : focusedTabId()),
      "separator",
      { heading: "Spaces" },
      ...LAYOUTS.map((l) => ({
        label: l.label,
        icon: l.icon,
        checked: l.value === session.layout,
        hint: isAway(l.value) && isMain() ? "In its own window" : undefined,
        onSelect: () => void goToLayout(l.value),
      })),
      ...modeItems("build"),
      "separator",
      {
        label: "Load Build again",
        icon: "reload",
        disabled: status().state === "starting",
        // One that has stopped is started again.
        onSelect: () => (failed() ? start() : void PAGE.reload(VIEW).catch(() => {})),
      },
      {
        label: isBrowsing(workspace()) ? "Go to the start screen" : "Close project",
        icon: "home",
        onSelect: props.shell.closeProject,
      },
      {
        label: apps().shown ? "Hide app rail" : "Show app rail",
        icon: "rail",
        hint: keysOf("appRail"),
        onSelect: () => setShown(!apps().shown),
      },
      ...userMenu(),
      { label: "Settings", icon: "settings", onSelect: props.shell.openSettings },
    ];
    openMenu(e.currentTarget, "More", items, "end");
  };

  const side = () => sidebarSide(arrangement());
  /** The tab in use is on the other side than the list of conversations. */
  const beside = pageBeside;
  const share = () => {
    const { split } = session.panels.build;
    if (split !== UNMOVED) return split;
    // Where both can't have enough, the page gets what Build would only waste.
    const list = WITH_LIST / size().width;
    return list > 0.62 ? UNMOVED : Math.max(UNMOVED, list);
  };
  const shownPage = () =>
    props.shell.url() === NEW_TAB ? undefined : (session.activeTabId ?? undefined);
  /** Its own list is out of sight: it hides itself, or there is no room for it next to a page. */
  const bare = () => arrangement().compact || (beside() && size().width * share() < WITH_LIST - 12);
  /** Over the rail of apps the pointer is at the edge too, and only Nagi can tell. */
  const Rim = () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const peek = (out: boolean) => void call("t3_peek", { out }).catch(() => {});
    watchRim({
      side,
      enter: () => {
        timer = setTimeout(peek, OPEN_AFTER_RAIL, true);
      },
      leave: () => {
        clearTimeout(timer);
        peek(false);
      },
    });
    onCleanup(() => clearTimeout(timer));
    return null;
  };

  /** Where Build has its list when it comes out over the sheet, in the interface's pixels. */
  const listAt = () => {
    const page = root.querySelector(".t3-page")?.getBoundingClientRect();
    if (!page) return undefined;
    const wide = listWidth();
    return new DOMRect(
      side() === "left" ? page.left : page.right - wide,
      page.top,
      wide,
      page.height,
    );
  };
  /** The list's lower end, with the switch in it. */
  const switchAt = () => {
    const list = listAt();
    return list && new DOMRect(list.left, list.bottom - SWITCH, list.width, SWITCH);
  };
  const lifts = listen("t3:lift", ({ mode }) => void liftFromBuild(mode, switchAt));
  onCleanup(() => void lifts.then((off) => off()));
  // From here on the list follows the pointer by itself.
  createEffect(() => {
    if (!props.shown || !viewReady() || !isUp(VIEW) || listOut() === null) return;
    // Left only a moment ago, it is still up and was not shown anew.
    void settleList();
    settled = false;
    if (untrack(listOut) && arrangement().compact)
      leftMeanwhile(listAt, () => void call("t3_peek", { out: false }).catch(() => {}));
    setListOut(null);
  });

  const untrusted = () => {
    const here = workspace();
    return here?.path && !here.trusted ? here : null;
  };

  const bar: Bar = {
    get narrow() {
      return Math.max(size().width, barRoom()) < NARROW;
    },
    railOpen: false,
    splitOn: false,
    askOpen: false,
    notebookOpen: false,
    onSplit: props.shell.toggleBeside,
    onNotebook: () => {},
    onAsk: () => props.shell.page.ask("ask"),
    onMore: more,
    get build() {
      return {
        ready: viewReady() && !failed(),
        beside: beside(),
        fits: fitsBeside(),
        page: beside() && shownPage() !== undefined,
      };
    },
  };
  createRenderEffect(() => {
    if (props.shown) props.shell.setBar(bar);
  });

  return (
    <div class="bw t3" ref={root}>
      <Show when={props.shown}>
        <h1 class="ui-hidden">Build</h1>
        <Show when={arrangement().compact}>
          <Rim />
        </Show>
        <Show when={untrusted()}>
          {(project) => (
            <div class="t3-trust" role="status">
              <p>{project().name} isn't trusted yet, so no agent works in it.</p>
              <Button onClick={props.shell.askTrust}>Trust this project…</Button>
            </div>
          )}
        </Show>
        <div class="t3-row" data-sidebar={side()} ref={row}>
          <section
            class="t3-page"
            data-region="document"
            data-sidebar={side()}
            data-build=""
            data-left={standsAt("left") ? "" : undefined}
            data-right={standsAt("right") ? "" : undefined}
            aria-label="Build"
            tabIndex={-1}
            style={beside() ? { flex: `${share()} 1 0` } : undefined}
          >
            <Show
              when={status().state === "ready"}
              fallback={<Waiting onRetry={start} bare={bare()} out={!!listOut()} />}
            >
              <BrowserPane tabId={VIEW} surface={PAGE}>
                <Show when={!viewReady() || !isUp(VIEW)}>
                  <Waiting onRetry={start} bare={bare()} out={!!listOut()} />
                </Show>
              </BrowserPane>
            </Show>
          </section>
          <Show when={beside()}>
            <Splitter
              label="Width of the page beside Build"
              orientation="vertical"
              invert={side() === "right"}
              value={share()}
              min={SHARES[0]}
              max={SHARES[1]}
              scale={row.clientWidth}
              onInput={(v) =>
                patchPanels({ split: Math.min(SHARES[1], Math.max(SHARES[0], v)) }, false)
              }
              onCommit={saveSession}
              onReset={() => patchPanels({ split: UNMOVED })}
            />
            {/* A share below 1 leaves room empty when this is alone, as a page in fullscreen is. */}
            <div class="t3-beside" style={{ flex: `${pageFullscreen() ? 1 : 1 - share()} 1 0` }}>
              {/* Along the top they are over both. */}
              <Show when={arrangement().tabs !== "top"}>
                <TabStrip
                  onSelect={props.shell.selectTab}
                  onNewTab={() => void props.shell.newTab()}
                  onTrust={props.shell.askTrust}
                  actions={props.shell.actions}
                />
              </Show>
              <section
                class="sh-half sheet"
                data-region="document"
                data-page={shownPage()}
                data-filling={shownPage() && shownPage() === pageFullscreen() ? "" : undefined}
                aria-label="Page"
                tabIndex={-1}
              >
                <div class="sh-half-body">
                  <BrowserView id={session.activeTabId} shell={props.shell} pane={props.pane} />
                </div>
              </section>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
}

/**
 * The frame of the page, before it is there and under its picture as that fades in: the switch of
 * modes is where it is going to be, so it glides on, and nothing between two modes is empty.
 */
function Waiting(props: { onRetry: () => void; bare: boolean; out: boolean }) {
  // Once Build is there it comes up over this, which is no pointer leaving.
  const left = () => props.bare && !viewReady() && setListOut(false);
  const held = (list: HTMLElement) => {
    onCleanup(leftMeanwhile(() => list.getBoundingClientRect(), left));
  };
  return (
    <div class="t3-frame" data-hides={props.bare ? "" : undefined}>
      <Show when={!props.bare || props.out}>
        <div
          ref={held}
          class="t3-side"
          onPointerLeave={left}
          data-over={props.bare ? "" : undefined}
          style={props.bare ? { width: `${listWidth()}px` } : undefined}
        >
          <ModeSwitch />
        </div>
      </Show>
      <div class="t3-sheet">
        <div class="t3-wait" role={failed() ? "alert" : "status"} hidden={viewReady() && !failed()}>
          <Show when={!failed()}>
            <span class="sb-loading" aria-hidden="true" />
          </Show>
          <p>
            {status().message ??
              (failed()
                ? "Build could not start."
                : viewLate()
                  ? "Build is taking longer than it should."
                  : "Getting Build ready")}
          </p>
          <Show when={viewLate() && !failed()}>
            <Button onClick={() => void PAGE.reload(VIEW).catch(() => {})}>Load Build again</Button>
          </Show>
          <Show when={failed()}>
            <Button kind="primary" onClick={props.onRetry}>
              Try again
            </Button>
          </Show>
        </div>
      </div>
    </div>
  );
}
