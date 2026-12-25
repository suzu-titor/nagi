import { createEffect, Show } from "solid-js";
import { saveSession, session } from "../../lib/app-state";
import { sidebarSide } from "../../lib/prefs/frame";
import { defaultSession } from "../../lib/session";
import { modalOpen, panelMotion, type Segment, Segmented, Splitter, useAppear } from "../../ui";
import { panel as appPanel, apps, dockWidth } from "../apps";
import { RAIL } from "../apps/model";
import { createGitSummary } from "../build";
import { conversation, focusComposer, startTask, threadId } from "../conversation";
import { look } from "../themes/appearance";
import { BrowserTool, shownPage } from "./BrowserTool";
import { BuildHead } from "./BuildHead";
import { BuildRail } from "./BuildRail";
import { CodeTool } from "./CodeTool";
import type { ShellController } from "./controller";
import { attempt, patchPanels } from "./data";
import { EdgeRail } from "./EdgeRail";
import { previewProposal, showPage } from "./navigate";
import { clampSize, fitColumns, GUTTER, LIMITS, largestColumn, NARROW, railGap } from "./panels";
import { Guarded, Keep, useSize } from "./parts";
import { waitingCount } from "./threads";
import { toolLabel } from "./tools";
import type { ShellPanes } from "./types";
import {
  arrangement,
  closeTool,
  type NarrowPane,
  narrowPane,
  setNarrowPane,
  setTalkWanted,
  showTalk,
  talkWanted,
} from "./view";

/** Below this much room beside the rail, an open tool takes all of it. */
export const SINGLE_SURFACE = 884;
const MIN_TALK = 420;
/** Files fit beside the editor from this width of tool. */
const FILES_BESIDE = 760;
/**
 * The row of tool names needs a window this wide, for the window's own buttons and the name of
 * the conversation beside it. "Back to conversation" takes a little more.
 */
const TOOL_ROW = 860;
const TOOL_ROW_COVERED = 900;
const DEFAULTS = defaultSession().panels.build;

/** Build: conversations on the left, the open one in the middle, one tool beside it. */
export function BuildShell(props: { shell: ShellController; panes: ShellPanes; shown: boolean }) {
  let root!: HTMLDivElement;
  const size = useSize(() => root);
  /** The bar runs over the application rail and its panel too. */
  const frame = useSize(() => root.closest<HTMLElement>(".sh-frame") ?? root);
  const panels = () => session.panels.build;
  const tool = () => session.buildTool;
  const narrow = () => size().width < NARROW;
  const side = () => sidebarSide(arrangement());
  const mirrored = () => side() === "right";
  /** What the sidebar keeps from a bare application rail on its own side. */
  const gap = () =>
    railGap(apps().shown && !apps().autoHide && !appPanel() ? arrangement().apps : null, side());
  const compact = () => arrangement().compact && !narrow();
  const rail = () =>
    narrow() || compact() || !panels().railOpen
      ? 0
      : fitColumns(size().width, panels().rail, [], gap()).rail;
  const area = () => size().width - (rail() ? rail() + GUTTER + gap() : 0);
  /** Where the first sheet begins, for the name in the bar above it. */
  const sheetAt = () => {
    const start = arrangement().apps === "left" ? dockWidth(frame().width) - GUTTER : GUTTER;
    if (mirrored() || !rail()) return start;
    // A sidebar keeps clear of a bare rail, where a sheet would touch it.
    return start + (start === RAIL ? GUTTER : 0) + rail() + GUTTER;
  };
  const single = () => narrow() || area() < SINGLE_SURFACE;

  /** The tool has taken the conversation's place. */
  const covered = () => !!tool() && single() && (!narrow() || narrowPane() === "tool");
  const toolShown = () => props.shown && !!tool() && (!single() || covered());
  const talkShown = () => {
    if (!narrow()) return !covered();
    return narrowPane() === "document" || (narrowPane() === "tool" && !tool());
  };
  const railShown = () =>
    props.shown && (narrow() ? narrowPane() === "tabs" : !compact() && panels().railOpen);
  const split = () => !single() && !!tool();

  let toolPane!: HTMLElement;
  const slides = () => props.shown && !narrow();
  panelMotion({
    open: () => !!railShown(),
    active: slides,
    el: () => root?.querySelector<HTMLElement>(".bw-row > .sb"),
    get edge() {
      return side();
    },
  });
  panelMotion({ open: () => split(), active: slides, el: () => toolPane, edge: "right" });
  useAppear(
    () => toolPane.children,
    () => session.buildTool,
  );
  useAppear(() => root.querySelectorAll(".bw-talk .cv-scroll"), threadId);

  const talkRange = () => [MIN_TALK, Math.floor((area() - GUTTER) / 2)] as const;
  const talkWidth = () => {
    const [least, most] = talkRange();
    return Math.round(Math.min(most, Math.max(least, panels().split * area())));
  };
  const toolWidth = () => (split() ? area() - GUTTER - talkWidth() : area());

  const git = createGitSummary(() => props.shown);
  const waiting = () => waitingCount(conversation.open);
  const pageId = () => (tool() === "browser" ? shownPage() : null);
  const openUrl = (url: string) =>
    void attempt("Couldn't open that page", () => showPage(url, null, props.shell.actions));

  createEffect(() => {
    if (!props.shown || !talkWanted()) return;
    if (!narrow() && single() && tool()) closeTool();
    setTalkWanted(false);
  });

  const back = () => {
    closeTool();
    focusComposer();
  };
  /**
   * Escape leaves an open tool, or its button, for the message box. A terminal
   * needs the key itself, and the conversation has its own use for it.
   */
  const onToolKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || !tool() || modalOpen()) return;
    if ((e.target as Element).closest(".xterm, dialog, .ui-menu, .bw-talk, .sb")) return;
    e.preventDefault();
    if (single()) closeTool();
    focusComposer();
  };

  const switcher = (): Segment<NarrowPane>[] => [
    { value: "tabs", label: "Conversations", icon: "rail" },
    { value: "document", label: "Conversation", icon: "agent" },
    ...(tool()
      ? [{ value: "tool" as const, label: toolLabel(tool() ?? "browser"), icon: "build" as const }]
      : []),
  ];
  const narrowValue = (): NarrowPane => {
    const now = narrowPane();
    if (now === "tabs") return "tabs";
    return now === "tool" && tool() ? "tool" : "document";
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hears Escape from the controls inside
    <div class="bw" ref={root} data-narrow={narrow() ? "" : undefined} onKeyDown={onToolKey}>
      <Show when={props.shown}>
        <BuildHead
          shell={props.shell}
          narrow={narrow()}
          covered={covered()}
          compact={frame().width < (covered() ? TOOL_ROW_COVERED : TOOL_ROW) * look().textSize}
          sheet={sheetAt()}
          waiting={waiting()}
          git={git()}
          onBack={back}
        />
      </Show>
      <div class="bw-row">
        <Show when={props.shown && compact()}>
          <EdgeRail side={side()} width={clampSize("rail", panels().rail)}>
            <BuildRail shell={props.shell} width={null} />
          </EdgeRail>
        </Show>
        <Show when={railShown()}>
          <BuildRail shell={props.shell} width={narrow() ? null : rail()} />
        </Show>
        <Show when={railShown() && !narrow()}>
          <Splitter
            label="Sidebar width"
            controls="nagi-rail"
            orientation="vertical"
            invert={mirrored()}
            value={rail()}
            min={LIMITS.rail[0]}
            max={largestColumn("rail", size().width - gap(), [])}
            onInput={(v) => patchPanels({ rail: clampSize("rail", v) }, false)}
            onCommit={saveSession}
            onReset={() => patchPanels({ rail: DEFAULTS.rail })}
          />
        </Show>

        <div class="bw-main" hidden={narrow() && narrowPane() === "tabs"}>
          <div class="bw-surfaces">
            <section
              class="bw-talk sheet"
              data-region="document"
              data-beside={split() ? "" : undefined}
              aria-label="Conversation"
              tabIndex={-1}
              hidden={!talkShown()}
              style={split() ? { flex: "none", width: `${talkWidth()}px` } : undefined}
            >
              <Show when={props.shown}>
                <props.panes.conversation
                  compact={false}
                  pageId={pageId()}
                  onOpenUrl={openUrl}
                  onTrust={props.shell.askTrust}
                  onBuild={() => {
                    showTalk();
                    void startTask().then(focusComposer);
                  }}
                  onPreview={previewProposal}
                />
              </Show>
            </section>
            <Show when={split()}>
              <Splitter
                label="Conversation width"
                orientation="vertical"
                value={talkWidth() / area()}
                min={talkRange()[0] / area()}
                max={talkRange()[1] / area()}
                scale={area()}
                onInput={(v) => patchPanels({ split: clampSize("split", v) }, false)}
                onCommit={saveSession}
                onReset={() => patchPanels({ split: DEFAULTS.split })}
              />
            </Show>
            <section
              ref={toolPane}
              class="bw-tool sheet"
              data-region="tool"
              data-page={
                toolShown() && tool() === "browser" ? (shownPage() ?? undefined) : undefined
              }
              aria-label={tool() ? toolLabel(tool() ?? "browser") : "Tool"}
              tabIndex={-1}
              hidden={!toolShown()}
            >
              {/* Native pages leave the window when hidden. The rest stay, to keep their work. */}
              <Show when={toolShown() && tool() === "browser"}>
                <BrowserTool shell={props.shell} panes={props.panes} />
              </Show>
              <Show when={toolShown() && tool() === "preview"}>
                <Guarded
                  what="the preview"
                  pane={props.panes.preview}
                  onTrust={props.shell.askTrust}
                />
              </Show>
              <Keep when={toolShown() && (tool() === "files" || tool() === "editor")}>
                <CodeTool
                  panes={props.panes}
                  shown={toolShown()}
                  beside={toolWidth() >= FILES_BESIDE}
                />
              </Keep>
              <Keep when={toolShown() && tool() === "changes"}>
                <Guarded what="Changes" pane={props.panes.changes} onTrust={props.shell.askTrust} />
              </Keep>
              <Keep when={toolShown() && tool() === "terminal"}>
                <Guarded
                  what="the terminal"
                  pane={props.panes.terminal}
                  onTrust={props.shell.askTrust}
                />
              </Keep>
            </section>
          </div>
        </div>
      </div>

      <Show when={props.shown && narrow()}>
        <nav class="sh-switcher" aria-label="Panes" data-region="switcher">
          <Segmented
            look="float"
            stacked
            label="Pane"
            value={narrowValue()}
            options={switcher()}
            onChange={setNarrowPane}
          />
        </nav>
      </Show>
    </div>
  );
}
