/**
 * Quick notes, tasks and the timer: each one object, kept in a file by the core.
 * Read once, shown from memory, saved shortly after a change and before Nagi closes.
 */
import { createSignal } from "solid-js";
import type { ListKind } from "../../lib/commands/newtab";
import { onFlush } from "../../lib/flush";
import { AppError, call } from "../../lib/ipc";
import { showToast } from "../../ui";

const DELAY = 500;

export function kept<T extends object>(kind: ListKind, empty: T, repair: (saved: unknown) => T) {
  const [value, setValue] = createSignal<T>(empty);
  const [loaded, setLoaded] = createSignal(false);
  let loading: Promise<void> | null = null;
  let waiting: T | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing: Promise<unknown> = Promise.resolve();

  const say = (what: string, cause: unknown) =>
    showToast(`${what}. ${cause instanceof AppError ? cause.message : "Try again."}`, {
      error: true,
    });

  const load = (): Promise<void> => {
    loading ??= call("newtab_list_read", { kind }).then(
      (saved) => {
        setValue(() => (saved ? repair(saved) : empty));
        setLoaded(true);
      },
      (cause) => {
        say("Couldn't read what was saved", cause);
        // A damaged file was set aside, so there is a clean start. Anything else
        // may pass, and saving over it would lose what is there.
        if (cause instanceof AppError && cause.code === "invalid") setLoaded(true);
        else loading = null;
      },
    );
    return loading;
  };

  const flush = (): Promise<unknown> => {
    clearTimeout(timer);
    const next = waiting;
    waiting = null;
    if (next) {
      writing = writing.then(() =>
        call("newtab_list_write", { kind, value: next }).catch((cause) => {
          waiting ??= next;
          say("Couldn't save", cause);
        }),
      );
    }
    return writing;
  };

  const set = (next: T, delay = DELAY): void => {
    setValue(() => next);
    waiting = next;
    clearTimeout(timer);
    timer = setTimeout(() => void flush(), delay);
  };

  onFlush(async () => {
    await flush();
    // It has been said already. Whoever is about to leave must know as well.
    if (waiting) throw new Error("Not saved.");
  });
  /** For tests, which start with an empty machine each time. */
  const forget = () => {
    clearTimeout(timer);
    loading = null;
    waiting = null;
    setValue(() => empty);
    setLoaded(false);
  };
  return { value, loaded, load, set, flush, forget };
}
