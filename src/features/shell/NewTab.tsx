import { createSignal, For, onCleanup, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import type { Shortcut } from "../../lib/contracts";
import { Icon, openMenu } from "../../ui";
import { removeSite } from "./data";
import { SiteDialog, type SiteEdit, SiteMark } from "./SiteDialog";

function Clock() {
  const [now, setNow] = createSignal(new Date());
  let timer: ReturnType<typeof setTimeout>;
  const tick = () => {
    setNow(new Date());
    timer = setTimeout(tick, 60_000 - (Date.now() % 60_000));
  };
  tick();
  onCleanup(() => clearTimeout(timer));
  return (
    <div class="nt-clock">
      <time>{now().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>
      <span>
        {now().toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })}
      </span>
    </div>
  );
}

/** Deliberately bare: a place to type, and the sites you chose. */
export function NewTab(props: { onNavigate: (text: string) => void }) {
  const [text, setText] = createSignal("");
  const [edit, setEdit] = createSignal<SiteEdit | null>(null);
  const menu = (event: MouseEvent, site: Shortcut) =>
    openMenu(event, site.title, [
      { label: "Edit", icon: "edit", onSelect: () => setEdit({ list: "shortcuts", site }) },
      { label: "Remove", icon: "trash", onSelect: () => removeSite("shortcuts", site) },
    ]);
  return (
    <div class="nt">
      <div class="nt-inner">
        <Show when={settings()?.showClock}>
          <Clock />
        </Show>
        <form
          class="nt-search"
          onSubmit={(e) => {
            e.preventDefault();
            if (text().trim()) props.onNavigate(text().trim());
          }}
        >
          <Icon name="search" size={18} />
          <input
            type="text"
            aria-label="Search the web or enter an address"
            placeholder="Search the web or enter an address"
            spellcheck={false}
            autocomplete="off"
            onInput={(e) => setText(e.currentTarget.value)}
          />
        </form>
        <ul class="nt-sites" aria-label="Shortcuts">
          <For each={settings()?.shortcuts}>
            {(site) => (
              <li>
                <button
                  type="button"
                  class="nt-site"
                  title={site.url}
                  onClick={() => props.onNavigate(site.url)}
                  onContextMenu={(e) => menu(e, site)}
                >
                  <SiteMark url={site.url} title={site.title} large />
                  <span>{site.title}</span>
                </button>
                <button
                  type="button"
                  class="nt-more"
                  aria-label={`Change ${site.title}`}
                  aria-haspopup="menu"
                  onClick={(e) => menu(e, site)}
                >
                  <Icon name="more" size={14} />
                </button>
              </li>
            )}
          </For>
          <li>
            <button type="button" class="nt-site" onClick={() => setEdit({ list: "shortcuts" })}>
              <span class="sh-mark nt-add" data-large>
                <Icon name="plus" />
              </span>
              <span>Add shortcut</span>
            </button>
          </li>
        </ul>
      </div>
      <SiteDialog edit={edit()} onClose={() => setEdit(null)} />
    </div>
  );
}
