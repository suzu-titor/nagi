/**
 * Shows 1–9 jump hint badges on Build's thread rows while Ctrl is held (Build only).
 * Uses a brief hold delay so quick shortcuts like Ctrl+C / Ctrl+V do not flicker.
 */
import { createSignal, onCleanup, onMount } from "solid-js";
import { session } from "../../lib/app-state";
import { modalOpen } from "../../ui";

const HOLD_DELAY_MS = 180;

const [visible, setVisible] = createSignal(false);

export const jumpHintsVisible = visible;

/** Attaches window listeners while Build's sidebar is mounted. */
export function useJumpHints(): void {
  onMount(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;

    const hide = () => {
      clearTimeout(timer);
      timer = undefined;
      setVisible(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (session.layout !== "build" || modalOpen()) {
        hide();
        return;
      }
      if (e.key === "Control" && !e.altKey && !e.shiftKey && !e.metaKey) {
        if (visible() || timer !== undefined) return;
        timer = setTimeout(() => {
          timer = undefined;
          if (session.layout === "build" && !modalOpen()) setVisible(true);
        }, HOLD_DELAY_MS);
      } else if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) {
        hide();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Control" || !e.ctrlKey) hide();
    };

    const onVisibility = () => {
      if (document.hidden) hide();
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", hide);
    document.addEventListener("visibilitychange", onVisibility);

    onCleanup(() => {
      hide();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", onVisibility);
    });
  });
}
