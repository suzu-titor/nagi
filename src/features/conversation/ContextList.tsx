import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import type { AgentRun, ContextAttachment } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { IconButton } from "../../ui";
import { siteName } from "../shell/sites";
import { chosenProvider, draft, patchDraft, removeContext, runs, turn } from "./state";
import { contextHead, contextKey, contextText, isActive, isSource } from "./turn";

const size = (n: number) => `${n.toLocaleString()} characters`;

/** Exactly what an item adds to the message, with the lines Nagi puts above it. */
const text = (item: ContextAttachment) => [...contextHead(item), "", contextText(item)].join("\n");

function missing(item: ContextAttachment): string | null {
  if (!isSource(item)) return null;
  const { truncated, frames, fields } = item.omitted;
  const parts = [
    truncated && "only the first part was read",
    frames > 0 && `${frames} embedded ${frames === 1 ? "frame" : "frames"} could not be read`,
    fields > 0 && "form fields were left out",
  ].filter(Boolean);
  return parts.length ? `Not everything is included: ${parts.join(", ")}.` : null;
}

/** How much of a page goes along, short enough to stand beside its name. */
function extent(item: ContextAttachment): string {
  if (!isSource(item)) return "";
  if (item.omitted.truncated) return "first part only";
  if (item.kind === "selection") return "selected text";
  const { frames } = item.omitted;
  return frames > 0 ? `${frames} ${frames === 1 ? "frame" : "frames"} left out` : "whole page";
}

const kind = (item: ContextAttachment) => {
  if (item.kind === "page") return `Page on ${siteName(item.source.url)}`;
  if (item.kind === "selection") return `Selected on ${siteName(item.source.url)}`;
  if (item.kind === "note") return item.part ? "Part of a notebook page" : "Notebook page";
  return item.kind === "result" ? "Helper's report" : "File";
};

function Chip(props: {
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

/** Everything the next message carries besides its text. Each item can be read and removed. */
export function ContextList(props: {
  onOpenUrl: (url: string) => void;
  /** Shows the whole text that will go out. */
  exact: boolean;
}) {
  const [open, setOpen] = createSignal<string | null>(null);
  const [rules] = createResource(
    // Codex has no place for instructions of Nagi's own.
    () =>
      props.exact &&
      chosenProvider()?.id !== "codex" && { mode: draft().mode, helpers: draft().helpers },
    (about) => call("run_rules", about),
  );
  const toggle = (key: string) => setOpen((now) => (now === key ? null : key));
  const any = () => turn().earlier.length + turn().context.length > 0;
  const shown = () => turn().context.find((item) => contextKey(item) === open());
  const reading = () =>
    draft().mode === "build" && runs().some((r) => r.mode === "ask" && !isActive(r.state));

  const Detail = (p: { children: JSX.Element }) => <div class="cv-detail">{p.children}</div>;
  const earlierTitle = (list: AgentRun[]) =>
    list.length === 1 ? "1 earlier message" : `${list.length} earlier messages`;

  return (
    <>
      <Show when={any()}>
        <ul class="cv-chips" aria-label="Goes with this message">
          <Show when={turn().earlier.length > 0}>
            <Chip
              title={earlierTitle(turn().earlier)}
              detail=""
              open={open() === "earlier"}
              onOpen={() => toggle("earlier")}
              onRemove={() => {
                removeContext(...turn().earlier.map((run) => run.id));
              }}
            />
          </Show>
          <For each={turn().context}>
            {(item) => (
              <Chip
                mark={isSource(item) ? item.label : undefined}
                title={item.title}
                detail={
                  turn().carried.includes(item)
                    ? "sent before"
                    : turn().reports.includes(item)
                      ? "helper's report"
                      : extent(item)
                }
                open={open() === contextKey(item)}
                onOpen={() => toggle(contextKey(item))}
                onRemove={() => removeContext(contextKey(item))}
              />
            )}
          </For>
        </ul>
      </Show>
      <Show when={open() === "earlier" && turn().earlier.length > 0}>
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
              {kind(item())}. {size(text(item()).length)}, for{" "}
              {chosenProvider()?.name ?? "the provider"}.{" "}
              <Show when={isSource(item()) && (item() as { source: { url: string } }).source.url}>
                {(url) => (
                  <button type="button" class="cv-link" onClick={() => props.onOpenUrl(url())}>
                    Open the page
                  </button>
                )}
              </Show>
            </p>
            <Show when={missing(item())}>{(what) => <p>{what()}</p>}</Show>
            <pre>{text(item())}</pre>
          </Detail>
        )}
      </Show>
      <Show when={turn().cut}>
        <p class="cv-hint" role="status">
          {turn().cut}
        </p>
      </Show>
      <Show when={reading()}>
        <label class="cv-check">
          <input
            type="checkbox"
            checked={draft().withReading}
            onChange={(e) => patchDraft({ withReading: e.currentTarget.checked })}
          />
          Also send the questions and pages from earlier
        </label>
      </Show>
      <Show when={props.exact}>
        <Detail>
          <Show when={rules.error}>
            <p role="alert">Nagi's fixed instructions could not be shown. They are sent as well.</p>
          </Show>
          <Show when={!rules.error && rules()}>
            <p>Nagi's fixed instructions, sent with every message like this:</p>
            <pre>{rules()}</pre>
            <p>Your message, {size(turn().characters)}:</p>
          </Show>
          <pre>{turn().prompt}</pre>
        </Detail>
      </Show>
    </>
  );
}
