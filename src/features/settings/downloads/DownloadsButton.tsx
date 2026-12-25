/** In the bar while something downloads, and until the list is cleared. */
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { Button, holdOverlay, IconButton, leave } from "../../../ui";
import { openSettings } from "../state";
import { DownloadList } from "./DownloadList";
import { forget, running, setUnseen, shown, unseen } from "./store";

function Popover(props: { anchor: HTMLElement; onClose: () => void }) {
  holdOverlay();
  let root!: HTMLDivElement;
  onCleanup(() => leave(root, { opacity: 0, scale: "0.97" }, { overlay: true }));
  const [spot, setSpot] = createSignal({ x: 0, y: 0 });
  const place = () => {
    const box = props.anchor.getBoundingClientRect();
    setSpot({
      x: Math.max(8, Math.min(box.right - root.offsetWidth, innerWidth - root.offsetWidth - 8)),
      y: box.bottom + 8,
    });
  };

  onMount(() => {
    place();
    root.focus();
    const outside = (e: Event) => {
      const at = e.target as Node;
      if (!root.contains(at) && !props.anchor.contains(at)) props.onClose();
    };
    addEventListener("pointerdown", outside, true);
    addEventListener("resize", place);
    onCleanup(() => {
      removeEventListener("pointerdown", outside, true);
      removeEventListener("resize", place);
    });
  });

  return (
    <Portal>
      <div
        ref={root}
        class="dl-pop"
        role="dialog"
        aria-label="Downloads"
        tabIndex={-1}
        style={{ left: `${spot().x}px`, top: `${spot().y}px` }}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          props.onClose();
          props.anchor.querySelector<HTMLElement>("button")?.focus();
        }}
      >
        <h2>Downloads</h2>
        <DownloadList items={shown()} />
        <footer>
          <Show when={shown().some((d) => !running(d))}>
            <Button kind="quiet" data-size="small" onClick={() => forget(shown())}>
              Clear finished
            </Button>
          </Show>
          <Button
            kind="quiet"
            data-size="small"
            onClick={() => {
              props.onClose();
              openSettings("general", "downloads");
            }}
          >
            All downloads
          </Button>
        </footer>
      </div>
    </Portal>
  );
}

export function DownloadsButton() {
  let anchor!: HTMLSpanElement;
  const [open, setOpen] = createSignal(false);
  const active = () => shown().filter((d) => d.state === "in_progress");
  /** Of everything downloading now, or nothing when a size is unknown. */
  const fraction = () => {
    const total = active().reduce((sum, d) => sum + (d.totalBytes ?? Number.NaN), 0);
    const got = active().reduce((sum, d) => sum + d.bytesReceived, 0);
    return total > 0 ? Math.min(1, got / total) : 0.25;
  };
  const toggle = () => {
    setOpen((v) => !v);
    setUnseen(false);
  };
  return (
    <Show when={shown().length > 0}>
      <span ref={anchor} class="dl-button">
        <IconButton
          icon="download"
          label={active().length ? `Downloads, ${active().length} in progress` : "Downloads"}
          aria-haspopup="dialog"
          aria-expanded={open()}
          pressed={open()}
          onClick={toggle}
        />
        <Show when={active().length}>
          <span class="dl-meter" style={{ "--done": fraction() }} />
        </Show>
        <Show when={!active().length && unseen() && !open()}>
          <span class="dl-dot" />
        </Show>
        <Show when={open()}>
          <Popover anchor={anchor} onClose={() => setOpen(false)} />
        </Show>
      </span>
    </Show>
  );
}
