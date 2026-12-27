import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import type { CaptionPart } from "../../lib/commands/system";
import { call } from "../../lib/ipc";
import { isMac } from "../../lib/platform";
import { caption, frameState, pageFullscreen } from "./window-frame";

/** Lines on the device's own pixels, so the glyphs stay hairlines at every scale. */
function Glyph(props: { part: CaptionPart; scale: number; restore: boolean }) {
  const size = () => Math.round(10 * props.scale);
  const line = () => Math.max(1, Math.floor(props.scale));
  /** The middle of a line that starts on a pixel. */
  const at = (v: number) => v + line() / 2;
  const path = () => {
    const far = size() - line() / 2;
    const near = at(0);
    if (props.part === "minimize") return `M0 ${at(Math.floor(size() / 2))}H${size()}`;
    if (props.part === "close") return `M0 0 ${size()} ${size()}M${size()} 0 0 ${size()}`;
    if (!props.restore) return `M${near} ${near}H${far}V${far}H${near}Z`;
    const step = Math.round(2 * props.scale);
    return (
      `M${near} ${at(step)}H${far - step}V${far}H${near}Z` +
      `M${at(step)} ${at(step)}V${near}H${far}V${far - step}H${far - step}`
    );
  };
  return (
    <svg
      width={size() / props.scale}
      height={size() / props.scale}
      viewBox={`0 0 ${size()} ${size()}`}
      fill="none"
      stroke="currentColor"
      stroke-width={line()}
      aria-hidden="true"
    >
      <path d={path()} />
    </svg>
  );
}

const PARTS = ["minimize", "maximize", "close"] as const;

/**
 * Minimize, maximize and close. In the app Windows handles the pointer over them, which is what
 * brings up the Snap layouts; these draw them and take the keyboard.
 */
export function CaptionButtons() {
  let root!: HTMLDivElement;
  const [scale, setScale] = createSignal(devicePixelRatio || 1);
  const name = (part: CaptionPart) =>
    ({
      minimize: "Minimize",
      maximize: frameState().maximized ? "Restore" : "Maximize",
      close: "Close",
    })[part];

  onMount(() => {
    let told = "";
    const measure = () => {
      const ratio = devicePixelRatio || 1;
      setScale(ratio);
      const box = root.firstElementChild?.getBoundingClientRect();
      if (!box?.width) return;
      const size = {
        width: Math.round(box.width * ratio),
        height: Math.round(box.height * ratio),
      };
      const key = `${size.width},${size.height}`;
      if (key === told) return;
      told = key;
      void call("frame_buttons", size).catch(() => {
        told = "";
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    // A move to a screen with another scale changes the pixels, not the layout.
    addEventListener("resize", measure);
    onCleanup(() => {
      observer.disconnect();
      removeEventListener("resize", measure);
    });
  });

  if (isMac()) return null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: the window's buttons, not fields of a form
    <div
      ref={root}
      class="ui-caption"
      role="group"
      aria-label="Window"
      data-region="window"
      data-inactive={frameState().focused ? undefined : ""}
    >
      <For each={PARTS}>
        {(part) => (
          <button
            type="button"
            data-part={part}
            aria-label={name(part)}
            data-hover={caption().hover === part ? "" : undefined}
            data-pressed={caption().pressed === part ? "" : undefined}
            onClick={() => void call("frame_action", { action: part }).catch(() => {})}
          >
            <Glyph part={part} scale={scale()} restore={frameState().maximized} />
          </button>
        )}
      </For>
    </div>
  );
}

/** How long the way out of fullscreen is said. */
const NOTICE = 3000;

/**
 * Says how to get back, for a moment. It takes room rather than lying over the page, because a
 * page draws above everything, and a page must not be able to stand in for Nagi unseen.
 */
export function FullscreenNotice(props: { floating?: boolean }) {
  const [shown, setShown] = createSignal(false);
  createEffect(
    on([() => frameState().fullscreen, pageFullscreen], ([full]) => {
      setShown(full);
      if (!full) return;
      const timer = setTimeout(() => setShown(false), NOTICE);
      onCleanup(() => clearTimeout(timer));
    }),
  );
  return (
    <Show when={shown()}>
      <p class="sh-notice" role="status" data-floating={props.floating ? "" : undefined}>
        {pageFullscreen() ? "Press Esc to leave full screen" : "Press F11 to leave full screen"}
      </p>
    </Show>
  );
}
