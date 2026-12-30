import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js";
import { session, workspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { type Side, sidebarSide } from "../../lib/prefs/frame";
import { isAway, isMain } from "../../lib/windows";
import { Button, IconButton, type MenuItem, openMenu } from "../../ui";
import { apps, panel, setShown } from "../apps";
import { BrowserPane, isUp, type Surface } from "../browser";
import { handoffs } from "../handoff/state";
import { startingBuild } from "../handoff/words";
import { DownloadsButton } from "../settings/downloads/DownloadsButton";
import { BackgroundButton } from "../shell/BackgroundButton";
import type { ShellController } from "../shell/controller";
import { LAYOUTS } from "../shell/layouts";
import { NoteButton, noteItem } from "../shell/NoteButton";
import { goToLayout } from "../shell/navigate";
import { OPEN_AFTER_RAIL, watchRim } from "../shell/rim";
import { keysOf } from "../shell/shortcuts";
import { arrangement } from "../shell/view";
import { isBrowsing } from "../shell/workspaces";
import { painted } from "../themes";
import { userMenu } from "../users/state";
import { ModeSwitch, modeItems } from "../windows/ModeSwitch";
import {
  ensureRunning,
  isNewTo,
  isWaiting,
  newThread,
  notSent,
  openThread,
  status,
  threadsOf,
  toggleBuildSidebar,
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

const PAGE: Surface = {
  show: (_, bounds, under) => call("t3_show", { bounds, under }),
  move: (_, bounds) => call("t3_bounds", { bounds }),
  hide: () => call("t3_hide"),
  snapshot: async () => (viewReady() ? call("t3_snapshot") : null),
  keepsake: async () => (viewReady() ? call("t3_keepsake") : null),
  // Coming here in another project or theme, a picture of the last one would be wrong.
  scene: () => `${workspace()?.id} ${worn()}`,
  fades: true,
  lingers: 20_000,
  reload: () => call("t3_reload"),
  page: () => ({ url: "", ready: viewReady(), drawn: viewReady() }),
};

/** Build: the page of the service in `src-tauri/src/t3`, under a bar of Nagi's own. */
export function T3Shell(props: { shell: ShellController; shown: boolean }) {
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
    if (props.shown && viewReady() && document.activeElement === document.body) {
      void call("t3_focus").catch(() => {});
    }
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
  /** The rail of apps, or an app, stands between the page and the edge of the window. */
  const beside = (at: Side) =>
    apps().shown && arrangement().apps === at && (!apps().autoHide || panel() !== null);
  const RailButton = () => (
    <IconButton
      icon="rail"
      label="Show or hide sidebar"
      hidden={!viewReady() || failed()}
      onClick={toggleBuildSidebar}
    />
  );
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

  const untrusted = () => {
    const here = workspace();
    return here?.path && !here.trusted ? here : null;
  };

  return (
    <div class="bw t3">
      <Show when={props.shown}>
        <header class="bw-head" data-region="toolbar">
          <Show when={side() === "left"}>
            <RailButton />
          </Show>
          <BackgroundButton actions={props.shell.actions} />
          <h1 class="ui-hidden">Build</h1>
          <div class="bw-end">
            <DownloadsButton />
            <NoteButton />
            <IconButton icon="more" label="More" aria-haspopup="menu" onClick={more} />
            <Show when={side() === "right"}>
              <RailButton />
            </Show>
          </div>
        </header>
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
        <section
          class="t3-page"
          data-region="document"
          data-sidebar={side()}
          data-left={beside("left") ? "" : undefined}
          data-right={beside("right") ? "" : undefined}
          aria-label="Build"
          tabIndex={-1}
        >
          <Show when={status().state === "ready"} fallback={<Waiting onRetry={start} />}>
            <BrowserPane tabId={VIEW} surface={PAGE}>
              <Show when={!viewReady() || !isUp(VIEW)}>
                <Waiting onRetry={start} />
              </Show>
            </BrowserPane>
          </Show>
        </section>
      </Show>
    </div>
  );
}

/**
 * The frame of the page, before it is there and under its picture as that fades in: the switch of
 * modes is where it is going to be, so it glides on, and nothing between two modes is empty.
 */
function Waiting(props: { onRetry: () => void }) {
  return (
    <div class="t3-frame" data-hides={arrangement().compact ? "" : undefined}>
      <Show when={!arrangement().compact}>
        <div class="t3-side">
          <ModeSwitch />
        </div>
      </Show>
      <div class="t3-sheet">
        <div class="t3-wait" role={failed() ? "alert" : "status"} hidden={viewReady() && !failed()}>
          <Show when={!failed()}>
            <span class="sb-loading" aria-hidden="true" />
          </Show>
          <p>{status().message ?? (failed() ? "Build could not start." : "Getting Build ready")}</p>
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
