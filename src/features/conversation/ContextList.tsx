import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import type { AgentRun, ContextAttachment } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { IconButton } from "../../ui";
import { siteName } from "../shell/sites";
import { chosenProvider, draft, patchDraft, removeContext, runs, turn } from "./state";
import { contextKey, contextText, isActive, isSource } from "./turn";

const size = (n: number) => `${n.toLocaleString()} characters`;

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
export function ContextList(props: { onOpenUrl: (url: string) => void }) {
  const [open, setOpen] = createSignal<string | null>(null);
  const [exact, setExact] = createSignal(false);
  const [rules] = createResource(
    () => exact() && draft().mode === "ask",
    () => call("ask_rules"),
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
                for (const run of [...turn().earlier]) removeContext(run.id);
              }}
            />
          </Show>
          <For each={turn().context}>
            {(item) => (
              <Chip
                mark={isSource(item) ? item.label : undefined}
                title={item.title}
                detail={turn().carried.includes(item) ? "sent before" : ""}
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
            Nagi sends these again each time. The assistant itself remembers nothing between
            messages.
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
              {kind(item())}. {size(contextText(item()).length)}, for{" "}
              {chosenProvider()?.name ?? "the assistant"}.{" "}
              <Show when={isSource(item()) && (item() as { source: { url: string } }).source.url}>
                {(url) => (
                  <button type="button" class="cv-link" onClick={() => props.onOpenUrl(url())}>
                    Open the page
                  </button>
                )}
              </Show>
            </p>
            <Show when={missing(item())}>{(text) => <p>{text()}</p>}</Show>
            <pre>{contextText(item())}</pre>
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
      <Show when={any() || draft().text.trim()}>
        <button
          type="button"
          class="cv-link cv-exact"
          aria-expanded={exact()}
          onClick={() => setExact((v) => !v)}
        >
          {exact() ? "Hide what will be sent" : "Show exactly what will be sent"}
        </button>
      </Show>
      <Show when={exact()}>
        <Detail>
          <Show when={draft().mode === "ask" && rules()}>
            <p>Nagi's fixed instructions, sent with every question:</p>
            <pre>{rules()}</pre>
            <p>Your message, {size(turn().characters)}:</p>
          </Show>
          <pre>{turn().prompt}</pre>
        </Detail>
      </Show>
    </>
  );
}
