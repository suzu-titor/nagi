/** Pointing at parts of a page in Build and writing notes about them for the next message. */
import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { overlays, runtime } from "../../lib/app-state";
import type { PickMode, PickStep } from "../../lib/commands/pick";
import { Button, IconButton, Segmented } from "../../ui";
import { PickNote } from "./PickNote";
import {
  addToMessage,
  dropNote,
  pageLoaded,
  part,
  picking,
  remarks,
  startPicking,
  stepTo,
  stopPicking,
} from "./state";
import "./annotate.css";

const MODES: { value: PickMode; label: string }[] = [
  { value: "element", label: "Parts" },
  { value: "region", label: "Area" },
];
const STEPS: Record<string, PickStep> = {
  ArrowUp: "parent",
  ArrowDown: "here",
  ArrowLeft: "previous",
  ArrowRight: "next",
};
const paneOf = (tabId: string) =>
  document.querySelector<HTMLElement>(`[data-page-id="${CSS.escape(tabId)}"]`);

/** Turns the pointing on and off, from the bar over the page. */
export function PickButton(props: { tabId: string | null }) {
  const active = () => !!props.tabId && picking()?.tabId === props.tabId;
  return (
    <IconButton
      icon="pick"
      label={active() ? "Stop pointing" : "Point at parts of the page"}
      keys={active() ? "Esc" : undefined}
      pressed={active()}
      disabled={!props.tabId || !!runtime[props.tabId]?.error}
      onClick={() => {
        if (active()) stopPicking();
        else if (props.tabId) void startPicking(props.tabId);
      }}
    />
  );
}

/** What was noted so far, under the bar of the tool whose page it is about. */
export function PickBar(props: { tabId: string }) {
  let hint: HTMLButtonElement | undefined;
  const active = () => picking()?.tabId === props.tabId;
  const mine = () => remarks().filter((r) => r.part.tabId === props.tabId);
  const [pane, setPane] = createSignal<HTMLElement | null>(null);

  createEffect(() => {
    if (!active()) return void setPane(null);
    const found = paneOf(props.tabId);
    setPane(found);
    hint?.focus({ preventScroll: true });
    if (!found) return;
    // Another tool or another mode took its place. Nothing is pointed at that nobody sees.
    const watch = new ResizeObserver(() => {
      if (!found.clientWidth) stopPicking();
    });
    watch.observe(found);
    onCleanup(() => watch.disconnect());
  });
  createEffect(
    on(
      () => runtime[props.tabId]?.loading,
      (loading, before) => before && !loading && pageLoaded(props.tabId),
    ),
  );
  onCleanup(() => {
    if (active()) stopPicking();
  });
  onMount(() => {
    const leave = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !active() || part() || overlays() > 0 || e.defaultPrevented) return;
      e.preventDefault();
      stopPicking();
    };
    addEventListener("keydown", leave);
    onCleanup(() => removeEventListener("keydown", leave));
  });
  const onKey = (e: KeyboardEvent) => {
    const to = STEPS[e.key];
    if (!to) return;
    e.preventDefault();
    stepTo(to);
  };

  return (
    <Show when={active() || mine().length > 0}>
      <section class="an-bar" aria-label="Notes on this page">
        <Show when={active()}>
          <div class="an-ways">
            <Segmented
              label="What to point at"
              value={picking()?.mode ?? "element"}
              options={MODES}
              onChange={(mode) => void startPicking(props.tabId, mode)}
            />
            <button
              type="button"
              ref={hint}
              class="an-hint"
              onKeyDown={onKey}
              onClick={() => stepTo("here")}
            >
              {picking()?.mode === "region"
                ? "Draw a rectangle on the page"
                : "Click a part of the page, or use the arrow keys"}
            </button>
          </div>
        </Show>
        <Show when={mine().length > 0}>
          <div class="an-kept">
            <ul aria-label="Notes">
              <For each={mine()}>
                {(remark) => (
                  <li>
                    <Show when={remark.part.picture}>{(src) => <img src={src()} alt="" />}</Show>
                    <span title={remark.note || remark.part.text}>
                      {remark.note || remark.part.name}
                    </span>
                    <IconButton
                      icon="close"
                      size={12}
                      label={`Remove the note on ${remark.part.name}`}
                      onClick={() => dropNote(remark.id)}
                    />
                  </li>
                )}
              </For>
            </ul>
            <Show when={!part()}>
              <Button kind="primary" data-size="small" onClick={() => void addToMessage()}>
                Add to message
              </Button>
            </Show>
          </div>
        </Show>
      </section>
      <Show when={active() && pane()}>
        {(on) => <Show when={part()}>{(about) => <PickNote part={about()} pane={on()} />}</Show>}
      </Show>
    </Show>
  );
}
