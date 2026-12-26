import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { IconButton, showToast } from "../../ui";
import { settingsOpen } from "../settings/state";
import { bindShortcuts, keysOf } from "../shell/shortcuts";
import { capture, phrases } from "./audio";
import { available, Download, enabled, language, problem } from "./Model";
import "./dictation.css";

export function insert(box: HTMLTextAreaElement, words: string) {
  // Read the current caret after recognition. A selection made while waiting is still the user's text.
  const at = box.selectionEnd;
  const before = box.value.slice(0, at);
  const after = box.value.slice(at);
  const gap = before && !/\s$/.test(before) && !/^[.,!?;:]/.test(words) ? " " : "";
  const tail = after && !/^[\s.,!?;:]/.test(after) ? " " : "";
  box.setRangeText(gap + words + tail, at, at, "end");
  box.setSelectionRange(at + gap.length + words.length, at + gap.length + words.length);
  box.dispatchEvent(new Event("input", { bubbles: true }));
}

type Session = { box: HTMLTextAreaElement; stop: (discard: boolean) => void };
let active: Session | undefined;
export function abandon(box: HTMLTextAreaElement) {
  if (active?.box === box) active.stop(true);
}

function shortcut() {
  const here = document.activeElement
    ?.closest(".cv-box")
    ?.querySelector<HTMLButtonElement>(".dictate");
  const button =
    here ??
    Array.from(document.querySelectorAll<HTMLButtonElement>(".dictate")).find(
      (b) => b.getClientRects().length,
    );
  if (!button) return false;
  button.click();
  return true;
}

export function Microphone(props: { box: () => HTMLTextAreaElement; owner?: string | null }) {
  const [state, setState] = createSignal<"idle" | "starting" | "listening" | "finishing">("idle");
  const [level, setLevel] = createSignal(0);
  const [download, setDownload] = createSignal(false);
  onMount(() => onCleanup(bindShortcuts({ dictate: shortcut })));
  createEffect(() => {
    const box = props.box();
    const owner = props.owner;
    const project = workspace()?.id;
    if (!enabled() || settingsOpen()) abandon(box);
    onCleanup(() => {
      if (owner !== props.owner || project !== workspace()?.id || !box.isConnected) abandon(box);
    });
  });
  onCleanup(() => abandon(props.box()));

  async function toggle() {
    const box = props.box();
    if (active?.box === box) {
      active.stop(false);
      return;
    }
    if (box.readOnly || !enabled() || box.closest("[hidden]")) return;
    active?.stop(true);
    const abort = new AbortController();
    const { signal } = abort;
    const session = { box, stop };
    active = session;
    setState("starting");
    let heard = false;
    let work = Promise.resolve();
    const lang = language();
    const chunks = phrases((audio) => {
      work = work
        .then(async () => {
          if (active !== session) return;
          const words = await call("dictation_text", { audio, language: lang });
          if (active === session && words && visible()) {
            insert(box, words);
            heard = true;
          }
        })
        .catch((error) => {
          if (active !== session) return;
          stop(true);
          problem(error);
        });
    }, setLevel);
    function visible() {
      return (
        box.isConnected &&
        !box.closest("[hidden]") &&
        !document.hidden &&
        !box.readOnly &&
        box.getClientRects().length > 0
      );
    }
    function clear() {
      if (active === session) {
        active = undefined;
        setState("idle");
        setLevel(0);
      }
    }
    function stop(discard: boolean) {
      if (active !== session) return;
      const listening = state() === "listening";
      abort.abort();
      if (discard || state() === "starting") return clear();
      if (!listening) return;
      setState("finishing");
      chunks.flush();
      void work.then(() => {
        if (active === session && !heard)
          showToast("No speech heard. Move closer to your microphone and try again.");
        clear();
      });
    }
    const hide = () => stop(true);
    const lost = () => {
      if (signal.aborted) return;
      hide();
      showToast("The microphone stopped. Reconnect it and try again.", { error: true });
    };
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopImmediatePropagation();
          stop(false);
        }
      },
      { capture: true, signal },
    );
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.hidden) hide();
      },
      { signal },
    );
    window.addEventListener("pagehide", hide, { signal });
    const observer = new MutationObserver(() => {
      if (!visible()) hide();
    });
    for (let parent: HTMLElement | null = box; parent; parent = parent.parentElement)
      observer.observe(parent, {
        attributes: true,
        attributeFilter: ["hidden", "style", "class", "inert"],
      });
    const timeout = setTimeout(() => stop(false), 120000);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timeout);
        observer.disconnect();
      },
      { once: true },
    );
    try {
      const present = await available();
      if (signal.aborted) return;
      if (!present) {
        hide();
        setDownload(true);
        return;
      }
      box.focus();
      await capture(signal, chunks.push, lost);
      if (!signal.aborted) setState("listening");
    } catch (e) {
      if (signal.aborted) return;
      hide();
      if (!(e instanceof DOMException)) return problem(e);
      showToast(
        e.name === "NotAllowedError" || e.name === "SecurityError"
          ? "Allow microphone access for desktop apps in Windows Settings under Privacy & security, then Microphone. Allow Nagi when asked."
          : e.name === "NotFoundError"
            ? "No microphone found. Connect one and try again."
            : "Could not open the microphone. Close other apps using it and try again.",
        { error: true },
      );
    }
  }
  return (
    <Show when={enabled()}>
      <span class="dictation">
        <IconButton
          class="dictate"
          keys={keysOf("dictate")}
          pressed={state() !== "idle"}
          disabled={state() === "finishing"}
          icon={state() === "listening" ? "stop" : "microphone"}
          label={
            state() === "idle"
              ? "Start dictation"
              : state() === "finishing"
                ? "Recognising speech"
                : "Stop dictation"
          }
          onClick={toggle}
        />
        <Show when={state() === "listening"}>
          <span
            class="dictation-level"
            style={{ transform: `scaleX(${Math.max(0.1, level())})` }}
          />
        </Show>
      </span>
      <Download open={download()} close={() => setDownload(false)} />
    </Show>
  );
}
