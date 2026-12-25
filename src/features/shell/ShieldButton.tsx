import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import type { PageShield } from "../../lib/commands/system";
import { call, on } from "../../lib/ipc";
import { IconButton, openMenu } from "../../ui";

/** Quiet shield in the address field: how many requests this page blocked. */
export function ShieldButton(props: {
  tabId: string | undefined;
  url: string;
  onReload: () => void;
}) {
  const [page, setPage] = createSignal<PageShield | null>(null);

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

  const open = (at: HTMLElement) => {
    const current = page();
    const origin = (() => {
      try {
        return new URL(props.url).origin;
      } catch {
        return "";
      }
    })();
    openMenu(at, "Ads and trackers", [
      {
        label: "Block ads here",
        checked: current?.siteOn !== false && current?.on !== false,
        onSelect: () => {
          if (!origin) return;
          const next = current?.siteOn === false;
          void call("shield_set_site", { origin, on: next })
            .then(() => {
              load();
              props.onReload();
            })
            .catch(() => {});
        },
      },
      {
        label: "Reload",
        onSelect: () => props.onReload(),
      },
    ]);
  };

  /** Past a hundred the exact number is only in the button's name. */
  const count = () => ((page()?.blocked ?? 0) > 99 ? "99+" : String(page()?.blocked ?? 0));

  return (
    <Show when={props.tabId && page()?.on !== false}>
      <span class="sh-shield" style={{ "--digits": count().length }}>
        <IconButton
          icon="shield"
          label={page()?.blocked ? `${page()?.blocked} blocked on this page` : "Ads and trackers"}
          onClick={(e) => open(e.currentTarget)}
        />
        <Show when={(page()?.blocked ?? 0) > 0}>
          <span class="sh-shield-count">{count()}</span>
        </Show>
      </span>
    </Show>
  );
}
