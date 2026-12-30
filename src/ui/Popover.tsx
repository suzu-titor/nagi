import { createSignal, type JSX, onCleanup, onMount, untrack } from "solid-js";
import { Portal } from "solid-js/web";
import { place as placeUnder } from "./menu-place";
import { comesBack, leave } from "./motion";
import { cutPages, holdOverlay } from "./overlay";

/** A small sheet under the button that opened it. It leaves on Escape or a press elsewhere. */
export function Popover(props: {
  anchor: HTMLElement;
  label: string;
  /** Hangs it from that edge of the button, and above it when there is no room below. */
  align?: "start" | "end";
  /** Prefer opening above or below the anchor when `align` is set. */
  prefer?: "above" | "below";
  /** "small" is for a single choice, "narrow" for a floating request, "page" for a page of something else's. */
  size?: "small" | "narrow" | "page";
  /**
   * It came by itself. The keyboard stays where it is and the page goes on behind it, with an
   * opening cut out for this. It waits to be closed or answered.
   */
  quiet?: boolean;
  onClose: () => void;
  children: JSX.Element;
}) {
  // How it came decides how it goes.
  const quiet = untrack(() => props.quiet);
  if (!quiet) holdOverlay();
  let root!: HTMLDivElement;
  onCleanup(() => {
    if (quiet) void cutPages(null);
    else leave(root, { opacity: 0, scale: "0.97" }, { overlay: true });
  });
  const [spot, setSpot] = createSignal<{ x: number; y: number; origin?: string }>({ x: 0, y: 0 });
  const place = () => {
    const box = props.anchor.getBoundingClientRect();
    if (props.align) {
      const size = { width: root.offsetWidth, height: root.offsetHeight };
      const view = { width: innerWidth, height: innerHeight };
      setSpot(
        placeUnder({ kind: "under", box, align: props.align, prefer: props.prefer }, size, view),
      );
      return;
    }
    const [width, height] = [root.offsetWidth, root.offsetHeight];
    let minX = 8;
    let maxRight = innerWidth - 8;
    if (quiet) {
      const rail = document.querySelector<HTMLElement>(".sh-layout:not([hidden]) .sb");
      if (rail && rail.offsetWidth > 0) {
        const r = rail.getBoundingClientRect();
        if (r.left + r.width / 2 < innerWidth / 2) minX = Math.max(minX, r.right + 8);
        else maxRight = Math.min(maxRight, r.left - 8);
      }
      const appRail = document.querySelector<HTMLElement>(".ap-rail");
      if (appRail && appRail.offsetWidth > 0) {
        const a = appRail.getBoundingClientRect();
        if (a.left + a.width / 2 < innerWidth / 2) minX = Math.max(minX, a.right + 8);
        else maxRight = Math.min(maxRight, a.left - 8);
      }
    }
    const target = box.right - width;
    const x =
      minX + width <= maxRight
        ? Math.max(minX, Math.min(target, maxRight - width))
        : Math.max(8, Math.min(target, innerWidth - width - 8));
    const y = box.bottom + 8;
    setSpot({ x, y });
    const radius = Number.parseFloat(getComputedStyle(root).borderTopLeftRadius) || 0;
    if (quiet) void cutPages({ x, y, width, height, radius, scale: devicePixelRatio });
  };

  onMount(() => {
    comesBack(root);
    place();
    if (!quiet) root.focus();
    const outside = (e: Event) => {
      const at = e.target as Node;
      if (!root.contains(at) && !props.anchor.contains(at)) props.onClose();
    };
    if (!quiet) addEventListener("pointerdown", outside, true);
    addEventListener("resize", place);
    // Its height follows what is in it, which matters when it hangs above.
    const sized = (props.align || quiet) && new ResizeObserver(place);
    if (sized) {
      sized.observe(root);
      if (quiet) {
        sized.observe(props.anchor);
        if (props.anchor.parentElement) sized.observe(props.anchor.parentElement);
      }
    }
    onCleanup(() => {
      if (sized) sized.disconnect();
      removeEventListener("pointerdown", outside, true);
      removeEventListener("resize", place);
    });
  });

  return (
    <Portal>
      <div
        ref={root}
        class="ui-pop"
        data-size={props.size}
        data-quiet={quiet ? "" : undefined}
        data-region={quiet ? "alert" : undefined}
        role="dialog"
        aria-label={props.label}
        tabIndex={-1}
        style={{
          left: `${spot().x}px`,
          top: `${spot().y}px`,
          "transform-origin": spot().origin,
        }}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          props.onClose();
          props.anchor.querySelector<HTMLElement>("button")?.focus();
        }}
      >
        {props.children}
      </div>
    </Portal>
  );
}
