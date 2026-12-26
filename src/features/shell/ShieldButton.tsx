import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import type { PageShield } from "../../lib/commands/system";
import { call, on } from "../../lib/ipc";
import { IconButton, Popover } from "../../ui";
import { MistReport } from "./MistReport";

/** Quiet shield in the address field: how much Mist stopped on this page, and its report. */
export function ShieldButton(props: {
  tabId: string | undefined;
  url: string;
  onReload: () => void;
}) {
  let anchor!: HTMLSpanElement;
  const [page, setPage] = createSignal<PageShield | null>(null);
  const [open, setOpen] = createSignal(false);

  const load = () => {
    const id = props.tabId;
    if (!id) return setPage(null);
    void call("shield_page", { tabId: id })
      .then(setPage)
      .catch(() => setPage(null));
  };

  createEffect(() => {
    props.tabId;
    props.url;
    load();
  });
  createEffect((before) => {
    if (before !== undefined && before !== props.tabId) setOpen(false);
    return props.tabId;
  });

  createEffect(() => {
    let gone = false;
    let stop: (() => void) | undefined;
    onCleanup(() => {
      gone = true;
      stop?.();
    });
    void on("shield:page", (next) => {
      if (next.tabId === props.tabId) setPage(next);
    }).then((unlisten) => {
      if (gone) unlisten();
      else stop = unlisten;
    });
  });

  const origin = () => {
    try {
      const { origin } = new URL(props.url);
      return origin === "null" ? "" : origin;
    } catch {
      return "";
    }
  };
  const setSite = (on: boolean) =>
    void call("shield_set_site", { origin: origin(), on })
      .then(() => props.onReload())
      .catch(() => {})
      .finally(load);

  /** Past a hundred the exact number is only in the button's name. */
  const count = () => ((page()?.blocked ?? 0) > 99 ? "99+" : String(page()?.blocked ?? 0));

  return (
    <Show when={props.tabId && page()?.on !== false}>
      <span ref={anchor} class="sh-shield" style={{ "--digits": count().length }}>
        <IconButton
          icon={page()?.siteOn === false ? "shieldOff" : "shield"}
          label={
            page()?.siteOn === false
              ? "Mist is off on this site"
              : page()?.blocked
                ? `Mist: ${page()?.blocked} stopped on this page`
                : "Mist"
          }
          aria-haspopup="dialog"
          aria-expanded={open()}
          onClick={() => setOpen((v) => !v)}
        />
        <Show when={(page()?.blocked ?? 0) > 0}>
          <span class="sh-shield-count">{count()}</span>
        </Show>
        <Show when={open() && props.tabId}>
          {(tabId) => (
            <Popover anchor={anchor} label="Mist" onClose={() => setOpen(false)}>
              <MistReport
                tabId={tabId()}
                origin={origin()}
                page={page()}
                onSite={setSite}
                onClose={() => setOpen(false)}
              />
            </Popover>
          )}
        </Show>
      </span>
    </Show>
  );
}
