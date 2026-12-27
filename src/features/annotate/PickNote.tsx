import { createEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import { Portal } from "solid-js/web";
import type { Picked, PickStep } from "../../lib/commands/pick";
import { Button, IconButton } from "../../ui";
import { type Box, createFollower } from "../sticky/place";
import { beside } from "./beside";
import { addToMessage, keepNote, remarks, setWords, skip, stepTo, words } from "./state";

const STEPS: Record<string, PickStep> = {
  ArrowUp: "parent",
  ArrowDown: "child",
  ArrowLeft: "previous",
  ArrowRight: "next",
};

/** The note about one part. It lies over the page, which goes on, and the page can't see it. */
export function PickNote(props: { part: Picked; pane: HTMLElement }) {
  let root!: HTMLFormElement;
  let area!: HTMLTextAreaElement;
  const [box, setBox] = createSignal<Box | null>(null);
  const radius = () => Number.parseFloat(getComputedStyle(root).borderTopLeftRadius) || 0;
  const follow = createFollower(setBox, radius, "pick");
  const place = () => {
    const { x, y, width, height } = props.pane.getBoundingClientRect();
    const { spot } = props.part;
    const part = { ...spot, x: spot.x + x, y: spot.y + y };
    const size = { width: root.offsetWidth, height: root.offsetHeight };
    follow.to(beside(part, { x, y, width, height }, size));
  };
  onMount(() => {
    const sized = new ResizeObserver(place);
    sized.observe(root);
    sized.observe(props.pane);
    addEventListener("resize", place);
    onCleanup(() => {
      sized.disconnect();
      removeEventListener("resize", place);
      follow.end();
    });
  });
  createEffect(
    on(
      () => props.part,
      (now, before) => {
        place();
        // A part that only moved leaves the keyboard where it is.
        if (now.selector !== before?.selector) area.focus({ preventScroll: true });
      },
    ),
  );

  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    const to = e.altKey && !e.ctrlKey && !e.shiftKey ? STEPS[e.key] : undefined;
    if (to) stepTo(to);
    else if (e.key === "Escape") skip();
    else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void addToMessage();
    else if (e.key === "Enter" && !e.shiftKey && e.target === area) keepNote();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <Portal>
      <form
        ref={root}
        class="an-note"
        aria-label={`Note about ${props.part.name}`}
        data-ready={box() ? "" : undefined}
        style={{ left: `${box()?.x ?? 0}px`, top: `${box()?.y ?? 0}px` }}
        onKeyDown={onKey}
        onSubmit={(e) => {
          e.preventDefault();
          keepNote();
        }}
      >
        <header>
          <b>{props.part.region ? "Area" : props.part.name}</b>
          <span>{props.part.text}</span>
          <IconButton
            icon="up"
            size={14}
            label="Take what is around it"
            keys="Alt+↑"
            onClick={() => stepTo("parent")}
          />
          <IconButton
            icon="down"
            size={14}
            label="Take what is in it"
            keys="Alt+↓"
            onClick={() => stepTo("child")}
          />
          <IconButton
            icon="close"
            size={14}
            label="Leave this part alone"
            keys="Esc"
            onClick={skip}
          />
        </header>
        <textarea
          ref={area}
          rows={2}
          maxLength={4_000}
          aria-label="What about it?"
          placeholder="What should be different here?"
          value={words()}
          onInput={(e) => setWords(e.currentTarget.value)}
        />
        <footer>
          <Button
            kind="quiet"
            data-size="small"
            type="submit"
            title="Keep it and choose more (Enter)"
          >
            Choose more
          </Button>
          <Button
            kind="primary"
            data-size="small"
            title="Add to message (Ctrl+Enter)"
            onClick={() => void addToMessage()}
          >
            {remarks().length ? `Add ${remarks().length + 1} to message` : "Add to message"}
          </Button>
        </footer>
      </form>
    </Portal>
  );
}
