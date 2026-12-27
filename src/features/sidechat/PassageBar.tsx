/** What can be done with words selected in a reply: put them in a message, or ask beside it. */
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { Icon } from "../../ui";
import { draft, focusComposer, patchDraft } from "../conversation/state";
import { quote } from "./about";
import { openSide } from "./open";
import "./sidechat.css";

const WIDTH = 226;
const HEIGHT = 34;
const GAP = 6;

interface Passage {
  text: string;
  left: number;
  top: number;
}

export function PassageBar(props: { root: () => HTMLElement }) {
  const [passage, setPassage] = createSignal<Passage | null>(null);
  /** Only once the pointer is up, so nothing stands in the way while selecting. */
  let held = false;

  const look = () => {
    const chosen = getSelection();
    const text = chosen && !chosen.isCollapsed ? chosen.toString().trim() : "";
    const root = props.root();
    const range = text && chosen?.rangeCount ? chosen.getRangeAt(0) : null;
    const within = (node: Node) => {
      const el = node instanceof Element ? node : node.parentElement;
      return !!el?.closest(".cv-reply") && root.contains(el);
    };
    if (held || !range || !within(range.startContainer) || !within(range.endContainer)) {
      return setPassage(null);
    }
    const area = root.getBoundingClientRect();
    const at = range.getBoundingClientRect();
    // Scrolled out of sight.
    if (at.bottom < area.top || at.top > area.bottom) return setPassage(null);
    const above = at.top - HEIGHT - GAP;
    const top = above >= area.top ? above : Math.min(at.bottom + GAP, area.bottom - HEIGHT);
    const middle = at.left + at.width / 2 - WIDTH / 2;
    const left = Math.max(area.left + 4, Math.min(middle, area.right - WIDTH - 4));
    setPassage({ text, left, top });
  };
  onMount(() => {
    const down = (e: PointerEvent) => {
      held = !(e.target as Element).closest?.(".sc-passage");
    };
    const up = () => {
      held = false;
      setTimeout(look);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !passage()) return;
      e.preventDefault();
      e.stopPropagation();
      getSelection()?.removeAllRanges();
    };
    document.addEventListener("selectionchange", look);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("keydown", key, true);
    props.root().addEventListener("scroll", look, { passive: true });
    onCleanup(() => {
      document.removeEventListener("selectionchange", look);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("keydown", key, true);
      props.root().removeEventListener("scroll", look);
    });
  });
  const done = (then: (text: string) => void) => {
    const text = passage()?.text;
    getSelection()?.removeAllRanges();
    setPassage(null);
    if (text) then(text);
  };

  return (
    <Show when={passage()}>
      {(at) => (
        <Portal>
          <div
            class="sc-passage"
            role="toolbar"
            aria-label="Selected words"
            style={{ left: `${at().left}px`, top: `${at().top}px`, width: `${WIDTH}px` }}
            // The selection stays while a button is pressed.
            onMouseDown={(e) => e.preventDefault()}
          >
            <button
              type="button"
              onClick={() =>
                done((text) => {
                  patchDraft({ text: quote(draft().text, text) });
                  focusComposer();
                })
              }
            >
              <Icon name="edit" size={14} />
              Cite
            </button>
            <button type="button" onClick={() => done(openSide)}>
              <Icon name="ask" size={14} />
              Ask in side chat
            </button>
          </div>
        </Portal>
      )}
    </Show>
  );
}
