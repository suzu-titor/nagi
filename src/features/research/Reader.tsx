import { Show } from "solid-js";
import { runtime, tabs } from "../../lib/app-state";
import type { ResearchSource } from "../../lib/commands/research";
import { Button, Icon, IconButton, openMenu } from "../../ui";
import { siteName, when } from "../shell/sites";
import { askAcross } from "./ask";
import { openLive, readAgain, reading } from "./collect";
import { KeptText } from "./KeptText";
import { openStart } from "./place";
import { sourceMenu } from "./source-menu";
import { attempt } from "./state";

/** Where a source is from, in a word or two. */
export const originOf = (source: ResearchSource): string =>
  source.url
    ? siteName(source.url)
    : source.path
      ? // At the top of the project the path is only the name again.
        source.path.includes("/")
        ? source.path
        : "Project file"
      : "Notebook page";

/** How much was kept, and what was not. */
export function extentOf({ characters, omitted }: ResearchSource): string {
  if (!characters) return "";
  const words = Math.max(1, Math.round(characters / 6));
  const about = `About ${words.toLocaleString()} ${words === 1 ? "word" : "words"}`;
  const { truncated, frames } = omitted;
  if (truncated) return `${about}, the first part only`;
  return frames > 0
    ? `${about}, without ${frames} embedded ${frames === 1 ? "frame" : "frames"}`
    : about;
}

/** What to do when there is only an address so far. */
export function NoText(props: { source: ResearchSource }) {
  const waiting = () => reading[props.source.id];
  return (
    <div class="rs-notext" role="status">
      <Show when={!waiting()} fallback={<p>Nagi is loading this page and will keep its text.</p>}>
        <p>There is no kept text for this source yet. Open its page, and Nagi reads it there.</p>
        <Button kind="primary" onClick={() => void readAgain(props.source)}>
          Open and read
        </Button>
      </Show>
    </div>
  );
}

/** One source, set as clean text. */
export function Reader(props: { source: ResearchSource }) {
  let scroller!: HTMLDivElement;
  const live = () => {
    const { url } = props.source;
    return url !== null && tabs.some((t) => (runtime[t.id]?.url ?? t.url) === url);
  };
  return (
    <section class="rs-reader" aria-label={props.source.title}>
      <header class="rs-head">
        <Button kind="quiet" icon="back" onClick={openStart}>
          Overview
        </Button>
        <span class="rs-gap" />
        <Show when={props.source.url}>
          {(url) => (
            <Button
              kind="quiet"
              icon="browse"
              onClick={() => void attempt("The page could not be opened.", () => openLive(url()))}
            >
              {live() ? "Go to the live page" : "Open the live page"}
            </Button>
          )}
        </Show>
        <Show when={props.source.characters > 0}>
          <Button kind="quiet" icon="agent" onClick={() => void askAcross([props.source])}>
            Ask
          </Button>
        </Show>
        <IconButton
          icon="more"
          label="More for this source"
          aria-haspopup="menu"
          onClick={(e) => openMenu(e.currentTarget, "This source", sourceMenu(props.source), "end")}
        />
      </header>
      <div class="rs-scroll" ref={scroller}>
        <div class="rs-sheet">
          <header class="rs-title">
            <h1>{props.source.title}</h1>
            <p>
              <Icon
                name={props.source.url ? "browse" : props.source.path ? "file" : "notebook"}
                size={14}
              />
              <span title={props.source.url ?? undefined}>{originOf(props.source)}</span>
              <span>Kept {when(props.source.capturedAt)}</span>
              <span>{extentOf(props.source)}</span>
            </p>
          </header>
          <Show when={props.source.characters > 0} fallback={<NoText source={props.source} />}>
            <KeptText source={props.source} scroller={() => scroller} />
          </Show>
        </div>
      </div>
    </section>
  );
}
