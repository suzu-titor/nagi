/** A list of sites the person keeps: shortcuts of the new tab, or pinned sites. */
import { createSignal, For } from "solid-js";
import { settings } from "../../lib/app-state";
import { Button, IconButton, rowsMove } from "../../ui";
import { removeSite } from "../shell/data";
import { SiteDialog, type SiteEdit, type SiteList, SiteMark } from "../shell/SiteDialog";
import { siteName } from "../shell/sites";

export function Sites(props: { list: SiteList; add: string; empty: string }) {
  const [edit, setEdit] = createSignal<SiteEdit | null>(null);
  return (
    <>
      <ul ref={rowsMove} class="se-sites">
        <For each={settings()?.[props.list]} fallback={<li class="se-empty">{props.empty}</li>}>
          {(site) => (
            <li data-setting={`${site.title} ${siteName(site.url)} site`}>
              <SiteMark url={site.url} title={site.title} />
              <span>{site.title}</span>
              <small>{siteName(site.url)}</small>
              <IconButton
                icon="edit"
                label={`Edit ${site.title}`}
                onClick={() => setEdit({ list: props.list, site })}
              />
              <IconButton
                icon="trash"
                label={`Remove ${site.title}`}
                onClick={() => removeSite(props.list, site)}
              />
            </li>
          )}
        </For>
      </ul>
      <div class="se-actions" data-setting={`${props.add} website`}>
        <Button icon="plus" onClick={() => setEdit({ list: props.list })}>
          {props.add}
        </Button>
      </div>
      <SiteDialog edit={edit()} onClose={() => setEdit(null)} />
    </>
  );
}
