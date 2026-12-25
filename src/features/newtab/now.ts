/** The time, updated only as often as what is shown can change. */
import { createEffect, createSignal, onCleanup } from "solid-js";
import type { LocaleInfo } from "../../lib/commands/newtab";
import { call } from "../../lib/ipc";

export function createNow(seconds: () => boolean): () => Date {
  const [now, setNow] = createSignal(new Date());
  createEffect(() => {
    const step = seconds() ? 1000 : 60_000;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      clearTimeout(timer);
      setNow(new Date());
      timer = setTimeout(tick, step - (Date.now() % step));
    };
    tick();
    // A sleeping computer or hidden window can leave the timer far behind.
    document.addEventListener("visibilitychange", tick);
    onCleanup(() => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    });
  });
  return now;
}

const REMEMBERED = "nagi.locale";

const isLocale = (value: unknown): value is LocaleInfo =>
  typeof (value as LocaleInfo | null)?.hour12 === "boolean" &&
  typeof (value as LocaleInfo).firstDay === "number";

/** Last answer from Windows, so the first paint is already right. */
function guess(): LocaleInfo {
  try {
    const saved = JSON.parse(localStorage.getItem(REMEMBERED) ?? "null");
    if (isLocale(saved)) return saved;
  } catch {
    // Nothing remembered yet.
  }
  const resolved = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions();
  return { hour12: resolved.hour12 === true, firstDay: 1 };
}

const [locale, setLocale] = createSignal<LocaleInfo>(guess());
let asked = false;

/** How Windows writes times and weeks. */
export function useLocale(): () => LocaleInfo {
  if (!asked) {
    asked = true;
    void call("newtab_locale").then(
      (answer) => {
        if (!isLocale(answer)) return;
        setLocale(answer);
        try {
          localStorage.setItem(REMEMBERED, JSON.stringify(answer));
        } catch {
          // Only the first paint of a later start is less sure.
        }
      },
      () => {
        asked = false;
      },
    );
  }
  return locale;
}
