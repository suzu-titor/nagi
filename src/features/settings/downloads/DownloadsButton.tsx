/** In the bar while something downloads, and until the list is cleared. */
import { createEffect, createSignal, Show } from "solid-js";
import { Button, IconButton, Popover } from "../../../ui";
import { openSettings } from "../state";
import { DownloadList } from "./DownloadList";
import { forget, running, setUnseen, shown, unseen } from "./store";

export function DownloadsButton() {
  let anchor!: HTMLSpanElement;
  const [open, setOpen] = createSignal(false);
  // Cleared, the list goes with its button. The next download brings back only the button.
  createEffect(() => {
    if (!shown().length) setOpen(false);
  });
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
          <Popover anchor={anchor} label="Downloads" onClose={() => setOpen(false)}>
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
                  setOpen(false);
                  openSettings("general", "downloads");
                }}
              >
                All downloads
              </Button>
            </footer>
          </Popover>
        </Show>
      </span>
    </Show>
  );
}
