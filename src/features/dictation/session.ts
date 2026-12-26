import { call } from "../../lib/ipc";
import { showToast } from "../../ui";
import { capture, phrases } from "./audio";
import { insert, untilTypingStops } from "./insert";
import { dictation, report } from "./model";

/** Listening ends by itself after this long, in case it was forgotten. */
const LIMIT = 120_000;
/** How often to ask whether the window can still be seen. */
const LOOK = 1_000;

export type Phase = "idle" | "starting" | "listening" | "finishing";

interface Session {
  box: HTMLTextAreaElement;
  /** Turns the microphone off. The words still being recognised are kept or dropped. */
  stop: (words: "keep" | "drop") => void;
}
/** There is one microphone, so one box at a time. */
let active: Session | null = null;

export const isActive = (box: HTMLTextAreaElement) => active?.box === box;

/** Ends dictation into this box, if there is any. */
export function stop(box: HTMLTextAreaElement, words: "keep" | "drop"): void {
  if (active?.box === box) active.stop(words);
}

export interface Listener {
  /** Whether the box still holds the message that was being dictated. */
  same: () => boolean;
  phase: (now: Phase) => void;
  level: (loud: number) => void;
}

const shown = (box: HTMLTextAreaElement) =>
  box.isConnected && !box.readOnly && !box.closest("[hidden]") && box.getClientRects().length > 0;

function refusal(error: DOMException): string {
  if (error.name === "NotFoundError") return "No microphone found. Connect one and try again.";
  if (error.name === "NotAllowedError" || error.name === "SecurityError") {
    return "Windows does not let Nagi use the microphone. In Windows Settings, open Privacy & security, then Microphone, and allow desktop apps.";
  }
  return "The microphone could not be opened. Close other apps that use it and try again.";
}

/** Listens and writes what it hears into the box, until it is stopped. Sends nothing. */
export async function listen(box: HTMLTextAreaElement, to: Listener): Promise<void> {
  active?.stop("drop");
  if (!shown(box)) return;
  /** Aborted when the microphone goes off, and when the last words are in. */
  const microphone = new AbortController();
  const whole = new AbortController();
  const quiet = untilTypingStops(box, whole.signal);
  const { language } = dictation();
  let now: Phase = "idle";
  let heard = false;
  let work = Promise.resolve();

  const session: Session = { box, stop: halt };
  active = session;
  const live = () => active === session;
  const go = (next: Phase) => {
    now = next;
    to.phase(next);
  };

  function end() {
    if (!live()) return;
    active = null;
    microphone.abort();
    whole.abort();
    go("idle");
  }

  function halt(words: "keep" | "drop") {
    if (!live()) return;
    if (words === "drop" || now === "starting") return end();
    if (now === "finishing") return;
    microphone.abort();
    go("finishing");
    speech.flush();
    void work.then(() => {
      if (live() && !heard) {
        showToast("No speech was heard. Check that the right microphone is chosen in Windows.");
      }
      end();
    });
  }

  const speech = phrases((audio) => {
    work = work.then(async () => {
      if (!live()) return;
      try {
        const words = await call("dictation_text", { audio, language });
        await quiet();
        if (!live()) return;
        if (!shown(box) || !to.same()) return end();
        if (!words) return;
        insert(box, words);
        heard = true;
      } catch (error) {
        if (!live()) return;
        end();
        report(
          error,
          "Nagi could not use the speech model. Delete it in Settings, then download it again.",
        );
      }
    });
  }, to.level);

  const lost = () => {
    if (microphone.signal.aborted) return;
    heard = true;
    halt("keep");
    showToast("The microphone was disconnected. Connect it and try again.", { error: true });
  };

  watch(box, microphone.signal, halt);
  go("starting");
  try {
    await capture(microphone.signal, speech.push, lost);
    if (!microphone.signal.aborted) go("listening");
  } catch (error) {
    if (microphone.signal.aborted) return;
    end();
    const said = error instanceof DOMException ? error : new DOMException();
    showToast(refusal(said), { error: true });
  }
}

/** Turns the microphone off for Escape, a closed pane, a window out of sight, or too long. */
function watch(box: HTMLTextAreaElement, signal: AbortSignal, halt: Session["stop"]): void {
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.isComposing) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    halt("keep");
  };
  window.addEventListener("keydown", onKey, { capture: true, signal });
  window.addEventListener("pagehide", () => halt("drop"), { signal });

  const panes = new MutationObserver(() => {
    if (!shown(box)) halt("drop");
  });
  const attributeFilter = ["hidden", "style", "class", "inert"];
  for (let at: HTMLElement | null = box; at; at = at.parentElement) {
    panes.observe(at, { attributes: true, attributeFilter });
  }

  // The page itself is not told when the window is minimized.
  const look = setInterval(() => {
    void call("frame_seen").then(
      (seen) => !seen && !signal.aborted && halt("keep"),
      () => {},
    );
  }, LOOK);
  const limit = setTimeout(() => {
    halt("keep");
    showToast("Dictation stops after two minutes. Press the microphone to go on.");
  }, LIMIT);

  signal.addEventListener("abort", () => {
    panes.disconnect();
    clearInterval(look);
    clearTimeout(limit);
  });
}
