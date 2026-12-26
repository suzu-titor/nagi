import { createSignal, type JSX, onCleanup, onMount } from "solid-js";
import { Portal } from "solid-js/web";
import { place as placeUnder } from "./menu-place";
import { leave } from "./motion";
import { holdOverlay } from "./overlay";

/** A small sheet under the button that opened it. It leaves on Escape or a press elsewhere. */
export function Popover(props: {
  anchor: HTMLElement;
  label: string;
  /** "start" hangs it from the left edge, and above when there is no room below. */
  align?: "start";
  onClose: () => void;
  children: JSX.Element;
}) {
  holdOverlay();
  let root!: HTMLDivElement;
  onCleanup(() => leave(root, { opacity: 0, scale: "0.97" }, { overlay: true }));
  const [spot, setSpot] = createSignal<{ x: number; y: number; origin?: string }>({ x: 0, y: 0 });
  const place = () => {
    const box = props.anchor.getBoundingClientRect();
    if (props.align) {
      const size = { width: root.offsetWidth, height: root.offsetHeight };
      const view = { width: innerWidth, height: innerHeight };
      setSpot(placeUnder({ kind: "under", box, align: "start" }, size, view));
      return;
    }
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
    // Its height follows what is in it, which matters when it hangs above.
    const sized = props.align && new ResizeObserver(place);
    if (sized) sized.observe(root);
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
