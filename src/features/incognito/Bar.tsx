/** The bar under the tabs: moving through a page's past, the address, and the rest. */
import { createEffect, createSignal, on, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import type { Bookmark } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { keywordSearch, SEARCH } from "../../lib/prefs/search";
import { IconButton, type MenuItem, openMenu, showToast } from "../../ui";
import { address } from "../browser/tab-actions";
import { keysOf } from "../shell/shortcuts";
import { isInsecure, siteName } from "../shell/sites";
import { tellBookmarks } from "./open";
import { active, current, doOn, go, open, reload } from "./pages";
import { NO_ASSISTANT } from "./Start";

/** More would not fit a menu. The rest are in the settings of the other windows. */
const MOST_LISTED = 20;

export function Bar(props: { field: (el: HTMLInputElement) => void; menu: () => MenuItem[] }) {
  let input!: HTMLInputElement;
  const [editing, setEditing] = createSignal(false);
  const [bookmarks, setBookmarks] = createSignal<Bookmark[]>([]);
  const url = () => current()?.url ?? "";
  const known = () => bookmarks().find((b) => b.url === url());
  // Those of every project, because this window is in none.
  const read = async () => {
    const all = [null, ...(await call("workspace_list")).map((w) => w.id)];
    const lists = await Promise.all(all.map((id) => call("bookmark_list", { workspaceId: id })));
    setBookmarks(lists.flat());
  };
  void read().catch(() => {});

  const shown = () => (url() && !editing() ? siteName(url()) : url());
  // Another tab or another page: whatever was being typed was meant for the one before.
  createEffect(
    on([active, url], () => {
      input.value = editing() ? url() : shown();
    }),
  );

  const submit = () => {
    const text = input.value.trim();
    if (!text) return;
    try {
      const to =
        keywordSearch(settings()?.search ?? SEARCH, text) ??
        address(text, settings()?.searchUrl ?? "https://duckduckgo.com/?q=%s");
      if (!to) return;
      input.blur();
      go(to);
      doOn(active(), { kind: "focus" });
    } catch (cause) {
      const why = cause instanceof AppError ? cause.message : "That address can't be opened.";
      showToast(why, { error: true });
    }
  };
  const mark = async () => {
    const page = current();
    if (!page?.url) return;
    const old = known();
    try {
      if (old) await call("bookmark_remove", { id: old.id });
      else {
        const title = page.title || siteName(page.url);
        await call("bookmark_add", { workspaceId: null, url: page.url, title });
      }
      await read();
      tellBookmarks();
    } catch {
      showToast("Couldn't change this bookmark. Try again.", { error: true });
    }
  };
  const saved = (): MenuItem[] =>
    bookmarks()
      .slice(0, MOST_LISTED)
      .map((b) => ({
        label: b.title || siteName(b.url),
        onSelect: () => (url() ? open(b.url) : go(b.url)),
      }));

  return (
    <div class="in-bar">
      <IconButton
        icon="back"
        label="Back"
        keys={keysOf("back")}
        disabled={!current()?.back}
        onClick={() => doOn(active(), { kind: "back" })}
      />
      <IconButton
        icon="forward"
        label="Forward"
        keys={keysOf("forward")}
        disabled={!current()?.forward}
        onClick={() => doOn(active(), { kind: "forward" })}
      />
      <Show
        when={current()?.loading}
        fallback={
          <IconButton
            icon="reload"
            label="Reload"
            keys={keysOf("reload")}
            disabled={!url()}
            onClick={() => reload()}
          />
        }
      >
        <IconButton
          icon="close"
          label="Stop loading"
          onClick={() => doOn(active(), { kind: "stop" })}
        />
      </Show>
      <div
        class="sh-address"
        data-editing={editing() ? "" : undefined}
        data-loading={current()?.loading ? "" : undefined}
      >
        <Show when={!editing() && isInsecure(url())} fallback={<span class="sh-address-lead" />}>
          <span class="sh-address-lead sh-insecure">Not secure</span>
        </Show>
        <input
          ref={(el) => {
            input = el;
            props.field(el);
          }}
          aria-label="Address"
          placeholder="Search or enter an address"
          autocomplete="off"
          spellcheck={false}
          onFocus={() => {
            setEditing(true);
            input.value = url();
            input.select();
          }}
          onBlur={() => {
            setEditing(false);
            input.value = shown();
          }}
          onKeyDown={(e) => {
            if (e.isComposing) return;
            if (e.key === "Enter") submit();
            else if (e.key === "Escape") {
              e.preventDefault();
              if (input.value === url()) return input.blur();
              input.value = url();
              input.select();
            }
          }}
        />
        <Show when={url()} fallback={<span class="sh-address-lead" />}>
          <IconButton
            icon="star"
            filled={!!known()}
            label={known() ? "Remove bookmark" : "Bookmark this page"}
            onClick={() => void mark()}
          />
        </Show>
      </div>
      <IconButton
        icon="agent"
        class="in-no-agent"
        label={NO_ASSISTANT}
        onClick={() => showToast(NO_ASSISTANT)}
      />
      <IconButton
        icon="more"
        label="More"
        aria-haspopup="menu"
        onClick={(e) => {
          const list = saved();
          const rows: MenuItem[] = list.length ? [{ label: "Bookmarks", items: list }] : [];
          openMenu(e.currentTarget, "More", [...rows, ...props.menu()], "end");
        }}
      />
    </div>
  );
}
