import { createEffect, createResource, createSignal, For, type JSX, on, Show } from "solid-js";
import type {
  AgentProvider,
  AgentRun,
  ContextAttachment,
  Permission,
  RunMode,
} from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { appear, Icon, IconButton } from "../../ui";
import { siteName } from "../shell/sites";
import { exactText } from "./exact";
import {
  activeRun,
  chosenProvider,
  draft,
  permission,
  removeContext,
  threadId,
  turn,
} from "./state";
import { contextKey, isKept, isSource, isTalk } from "./turn";

const size = (n: number) => `${n.toLocaleString()} characters`;

export function missing(item: ContextAttachment): string | null {
  if (!isSource(item)) return null;
  const { truncated, frames, fields, scans, transcript } = item.omitted;
  const parts = [
    truncated && "only the first part was read",
    frames > 0 && `${frames} embedded ${frames === 1 ? "frame" : "frames"} could not be read`,
    fields > 0 && "form fields were left out",
    scans && `${scans} ${scans === 1 ? "page has" : "pages have"} no text`,
    transcript && "what is said in the video was not read",
  ].filter(Boolean);
  return parts.length ? `Not everything is included: ${parts.join(", ")}.` : null;
}

/** How much of a page goes along, short enough to stand beside its name. */
export function extent(item: ContextAttachment): string {
  if (!isSource(item)) return "";
  if (item.omitted.truncated) return "first part only";
  if (item.kind === "selection") return "selected text";
  const { frames } = item.omitted;
  return frames > 0 ? `${frames} ${frames === 1 ? "frame" : "frames"} left out` : "whole page";
}

/** The page something was read on. Files and notes in Research have none. */
const pageOf = (item: ContextAttachment) =>
  isSource(item) && !isKept(item.source.url) && item.source.url;

export const kindOf = (item: ContextAttachment) => {
  if (isSource(item) && isKept(item.source.url)) return "Kept in Research";
  if (item.kind === "page") return `Page on ${siteName(item.source.url)}`;
  if (item.kind === "selection") return `Selected on ${siteName(item.source.url)}`;
  if (isTalk(item)) return "Another conversation";
  if (item.kind === "note") return item.part ? "Part of a notebook page" : "Notebook page";
  if (item.kind === "comment") return `Comment on ${item.path}`;
  if (item.kind === "path") return item.folder ? "Folder of the project" : "File of the project";
  if (item.kind === "image") return "Picture";
  if (item.kind === "terminal") return "Lines from a terminal";
  if (item.kind === "element") return "Part of a page";
  return item.kind === "result" ? "Helper's report" : "File";
};

/** One thing that goes along. Its name shows the exact text. */
export function Chip(props: {
  mark?: string;
  title: string;
  detail: string;
  open: boolean;
  onOpen: () => void;
  onRemove: () => void;
}) {
  return (
    <li class="cv-chip" data-open={props.open ? "" : undefined}>
      <button
        type="button"
        aria-expanded={props.open}
        title="Show the exact text"
        onClick={() => props.onOpen()}
      >
        <Show when={props.mark}>
          <b>{props.mark}</b>
        </Show>
        <span>{props.title}</span>
        <small>{props.detail}</small>
      </button>
      <IconButton
        icon="close"
        size={12}
        label={`Leave out ${props.title}`}
        onClick={() => props.onRemove()}
      />
    </li>
  );
}

export const Detail = (props: { children: JSX.Element }) => (
  <div class="cv-detail">{props.children}</div>
);

/** Every word that goes out with a message, Nagi's own instructions included. */
export function ExactText(props: {
  mode: RunMode;
  helpers: boolean;
  permission?: Permission;
  provider: AgentProvider | undefined;
  prompt: string;
}) {
  const [rules] = createResource(
    // Codex has no place for instructions of Nagi's own.
    () =>
      props.provider?.id !== "codex" && {
        mode: props.mode,
        helpers: props.helpers && !props.provider?.helpersReason,
        provider: props.provider?.id,
        permission: props.permission,
      },
    (about) => call("run_rules", about),
  );
  return (
    <Detail>
      <Show when={rules.error}>
        <p role="alert">Nagi's fixed instructions could not be shown. They are sent as well.</p>
      </Show>
      <Show when={!rules.error && rules()}>
        <p>Nagi's fixed instructions, sent with every message like this:</p>
        <pre>{rules()}</pre>
        <p>Your message, {size(props.prompt.length)}:</p>
      </Show>
      <pre>{props.prompt}</pre>
    </Detail>
  );
}

/**
 * Everything the next message carries besides its text. What this conversation already had is
 * one small sign, which opens. What was just added stands beside it by name. Each item can be
 * read and removed.
 */
export function ContextList(props: {
  /** A handoff has its own controls for earlier messages. */
  draftOnly?: boolean;
  provider?: AgentProvider;
  onOpenUrl: (url: string) => void;
  /** Shows the whole text that will go out. */
  exact: boolean;
  /** The page that is named above the box already. */
  above: string | null;
  /** What is shown in another way. */
  without?: (item: ContextAttachment) => boolean;
  /** The item whose exact text is shown. */
  open: string | null;
  onToggle: (key: string) => void;
}) {
  const items = () => (props.draftOnly ? draft().attachments : turn().context);
  const listed = () =>
    items().filter((item) => contextKey(item) !== props.above && !props.without?.(item));
  const history = () => !props.draftOnly && turn().earlier.length > 0;
  const had = (item: ContextAttachment) => !props.draftOnly && turn().carried.includes(item);
  const fresh = () => listed().filter((item) => !had(item));
  const carried = () => listed().filter(had);
  const shown = () => items().find((item) => contextKey(item) === props.open);

  const [unfolded, setUnfolded] = createSignal(false);
  const some = () => history() || carried().length > 0;
  const open = () => unfolded() && some();
  const fold = () => {
    setUnfolded(false);
    // The text of something that is folded away goes with it.
    const at = props.open;
    if (at === "earlier" || carried().some((item) => contextKey(item) === at))
      props.onToggle(at as string);
  };
  createEffect(on([threadId, () => activeRun()?.id], () => unfolded() && fold(), { defer: true }));
  const amount = () => {
    const [messages, sources] = [history() ? turn().earlier.length : 0, carried().length];
    return [
      messages && `${messages} ${messages === 1 ? "message" : "messages"}`,
      sources && `${sources} ${sources === 1 ? "source" : "sources"}`,
    ]
      .filter(Boolean)
      .join(", ");
  };

  const earlierTitle = (list: AgentRun[]) =>
    list.length === 1 ? "1 earlier message" : `${list.length} earlier messages`;

  return (
    <>
      <Show when={some() || fresh().length > 0}>
        <ul class="cv-chips" aria-label="Goes with this message">
          <Show when={some()}>
            <li class="cv-chip cv-context" data-open={open() ? "" : undefined}>
              <button
                type="button"
                aria-expanded={open()}
                title="What this conversation already had goes along again"
                onClick={() => (open() ? fold() : setUnfolded(true))}
              >
                <span>Context</span>
                <small>{amount()}</small>
                <Icon name="down" size={12} />
              </button>
            </li>
          </Show>
          <For each={fresh()}>
            {(item) => (
              <Chip
                mark={isSource(item) ? item.label : undefined}
                title={item.title}
                detail={
                  turn().reports.includes(item)
                    ? item.kind === "note"
                      ? "research"
                      : "helper's report"
                    : extent(item)
                }
                open={props.open === contextKey(item)}
                onOpen={() => props.onToggle(contextKey(item))}
                onRemove={() => removeContext(contextKey(item))}
              />
            )}
          </For>
        </ul>
      </Show>
      <Show when={open()}>
        <ul
          ref={(el) => requestAnimationFrame(() => appear([el]))}
          class="cv-chips cv-carried"
          aria-label="Context from this conversation"
        >
          <Show when={history()}>
            <Chip
              title={earlierTitle(turn().earlier)}
              detail=""
              open={props.open === "earlier"}
              onOpen={() => props.onToggle("earlier")}
              onRemove={() => {
                removeContext(...turn().earlier.map((run) => run.id));
              }}
            />
          </Show>
          <For each={carried()}>
            {(item) => (
              <Chip
                mark={isSource(item) ? item.label : undefined}
                title={item.title}
                detail=""
                open={props.open === contextKey(item)}
                onOpen={() => props.onToggle(contextKey(item))}
                onRemove={() => removeContext(contextKey(item))}
              />
            )}
          </For>
          <li class="cv-none">
            <button
              type="button"
              class="cv-link"
              onClick={() => {
                const ids = history() ? turn().earlier.map((run) => run.id) : [];
                removeContext(...ids, ...carried().map(contextKey));
              }}
            >
              Leave all out
            </button>
          </li>
        </ul>
      </Show>
      <Show when={props.open === "earlier" && history()}>
        <Detail>
          <p>
            Nagi sends these again each time. {chosenProvider()?.name ?? "The provider"} remembers
            nothing between messages.
          </p>
          <ul class="cv-earlier">
            <For each={turn().earlier}>
              {(run) => (
                <li>
                  <span>{run.text}</span>
                  <button type="button" class="cv-link" onClick={() => removeContext(run.id)}>
                    Leave out
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Detail>
      </Show>
      <Show when={shown()}>
        {(item) => (
          <Detail>
            <p>
              {kindOf(item())}. {size(exactText(item()).length)}, for{" "}
              {props.provider?.name ?? "the provider"}.{" "}
              <Show when={pageOf(item())}>
                {(url) => (
                  <button type="button" class="cv-link" onClick={() => props.onOpenUrl(url())}>
                    Open the page
                  </button>
                )}
              </Show>
            </p>
            <Show when={missing(item())}>{(what) => <p>{what()}</p>}</Show>
            <pre>{exactText(item())}</pre>
          </Detail>
        )}
      </Show>
      <Show when={!props.draftOnly && turn().cut}>
        <p class="cv-hint" role="status">
          {turn().cut}
        </p>
      </Show>
      <Show when={props.exact}>
        <ExactText
          mode={draft().mode}
          helpers={draft().helpers}
          permission={permission()}
          provider={chosenProvider()}
          prompt={turn().prompt}
        />
      </Show>
    </>
  );
}
