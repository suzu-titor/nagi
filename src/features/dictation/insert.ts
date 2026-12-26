// Chinese and Japanese are written without spaces between words.
const NO_SPACE =
  "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\u3000-\\u303f\\uff00-\\uffef";
const JOINS_BEFORE = new RegExp(`(^|[\\s([{"“‘${NO_SPACE}])$`, "u");
const JOINS_AFTER = new RegExp(`^($|[\\s.,!?;:)\\]}"”’…${NO_SPACE}])`, "u");

/** Puts words where the caret is now, with the spaces they need. What is selected stays. */
export function insert(box: HTMLTextAreaElement, words: string): void {
  const at = box.selectionEnd;
  const before = box.value.slice(0, at);
  const after = box.value.slice(at);
  const gap = JOINS_BEFORE.test(before) || JOINS_AFTER.test(words) ? "" : " ";
  const tail = JOINS_AFTER.test(after) || JOINS_BEFORE.test(words) ? "" : " ";
  const text = gap + words + tail;
  box.setSelectionRange(at, at);
  // This way Ctrl+Z still works, but only in the field that has the keyboard.
  if (document.activeElement !== box || !document.execCommand?.("insertText", false, text)) {
    box.setRangeText(text, at, at, "end");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  }
  const end = at + gap.length + words.length;
  box.setSelectionRange(end, end);
}

/** Someone who writes on after this long has finished a word. */
const PAUSE = 600;

/** Resolves when nobody is typing in the box, so that nothing lands inside a half-written word. */
export function untilTypingStops(box: HTMLTextAreaElement, signal: AbortSignal) {
  let last = Number.NEGATIVE_INFINITY;
  let composing = false;
  const typed = () => {
    last = performance.now();
  };
  box.addEventListener("keydown", (e) => e.key.length === 1 && !e.ctrlKey && typed(), { signal });
  box.addEventListener("compositionstart", () => (composing = true), { signal });
  box.addEventListener(
    "compositionend",
    () => {
      composing = false;
      typed();
    },
    { signal },
  );
  return async () => {
    for (;;) {
      const wait = composing ? PAUSE : last + PAUSE - performance.now();
      if (wait <= 0 || signal.aborted) return;
      await new Promise((done) => setTimeout(done, wait));
    }
  };
}
