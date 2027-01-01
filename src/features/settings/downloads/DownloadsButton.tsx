/** In the bar while something downloads, and until the list is cleared. */
import { createEffect, createSignal, Show } from "solid-js";
import { Button, IconButton, Popover } from "../../../ui";
import { openSettings } from "../state";
import { DownloadList } from "./DownloadList";
import { type Flash, flash, forget, running, setUnseen, shown, unseen } from "./store";

/** Lies over the icon for a moment: an arrow that lands when a file starts, a tick when it is there. */
function Sign(props: { of: Flash }) {
  return (
    <span class="dl-sign" data-kind={props.of.kind} aria-hidden="true">
      <svg
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        aria-hidden="true"
      >
        {props.of.kind === "began" ? (
          <>
            <path class="dl-arrow" d="M8 2.6v7.6M4.9 7.3 8 10.4l3.1-3.1" />
            <path d="M3 13.3h10" />
          </>
        ) : (
          <path class="dl-tick" pathLength="1" d="m3.4 8.5 3 2.9 6.2-6.7" />
        )}
      </svg>
    </span>
  );
}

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
    return total > 0 ? Math.min(1, got / total) : undefined;
  };
  /** With the list open, it says all of this itself. */
  const sign = () => (open() ? null : flash());
  const toggle = () => {
    setOpen((v) => !v);
    setUnseen(false);
  };
  return (
    <>
      <span class="ui-hidden" role="status">
        {flash()
          ? `${flash()?.kind === "began" ? "Downloading" : "Downloaded"} ${flash()?.name}`
          : ""}
      </span>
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
            <span
              class="dl-meter"
              data-unknown={fraction() === undefined ? "" : undefined}
              style={{ "--done": fraction() ?? 0.35 }}
            />
          </Show>
          <Show when={!active().length && unseen() && !open()}>
            <span class="dl-dot" />
          </Show>
          {/* A new one for each file, so that it plays again. */}
          <Show when={sign()} keyed>
            {(of) => <Sign of={of} />}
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
    </>
  );
}
