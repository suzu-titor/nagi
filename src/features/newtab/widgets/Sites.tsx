import { createSignal, For } from "solid-js";
import { settings } from "../../../lib/app-state";
import type { Shortcut } from "../../../lib/contracts";
import { Icon, openMenu } from "../../../ui";
import { removeSite } from "../../shell/data";
import { SiteDialog, type SiteEdit, SiteMark } from "../../shell/SiteDialog";
import { iconOf } from "../../shell/site-icons";
import { usePage } from "../context";

export function Sites() {
  const page = usePage();
  const [edit, setEdit] = createSignal<SiteEdit | null>(null);
  const open = (url: string) => void page.shell.navigate(url, page.tabId());
  const menu = (event: MouseEvent, site: Shortcut) =>
    openMenu(event, site.title, [
      { label: "Edit", icon: "edit", onSelect: () => setEdit({ list: "shortcuts", site }) },
      { label: "Remove", icon: "trash", onSelect: () => removeSite("shortcuts", site) },
    ]);
  return (
    <>
      <ul class="nt-sites" aria-label="Favourite sites">
        <For each={settings()?.shortcuts}>
          {(site) => (
            <li>
              <button
                type="button"
                class="nt-site"
                title={site.url}
                onClick={() => open(site.url)}
                onContextMenu={(e) => menu(e, site)}
              >
                <SiteMark url={site.url} title={site.title} icon={iconOf(site.url)} large />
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
            <span>Add site</span>
          </button>
        </li>
      </ul>
      <SiteDialog edit={edit()} onClose={() => setEdit(null)} />
    </>
  );
}
