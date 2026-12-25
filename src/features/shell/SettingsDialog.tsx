import { createSignal, createUniqueId, For, type JSX, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import type { Settings, Shortcut } from "../../lib/contracts";
import { Button, Dialog, IconButton, Segmented } from "../../ui";
import { removeSite, saveSettings } from "./data";
import { LayoutSettings } from "./LayoutSettings";
import { SiteDialog, type SiteEdit, type SiteList, SiteMark } from "./SiteDialog";
import { searchUrlProblem, siteName } from "./sites";

const ENGINES = [
  { name: "DuckDuckGo", url: "https://duckduckgo.com/?q=%s" },
  { name: "Google", url: "https://www.google.com/search?q=%s" },
  { name: "Bing", url: "https://www.bing.com/search?q=%s" },
  { name: "Brave Search", url: "https://search.brave.com/search?q=%s" },
];
const SUSPEND = [
  [5, "After 5 minutes"],
  [15, "After 15 minutes"],
  [30, "After 30 minutes"],
  [60, "After an hour"],
  [0, "Never"],
] as const;

function Row(props: { label: string; for?: string; note?: string; children: JSX.Element }) {
  return (
    <div class="sh-setting">
      <div>
        <Show when={props.for} fallback={<span>{props.label}</span>}>
          <label for={props.for}>{props.label}</label>
        </Show>
        <Show when={props.note}>
          <p>{props.note}</p>
        </Show>
      </div>
      {props.children}
    </div>
  );
}

function Toggle(props: { label: string; note?: string; on: boolean; set: (on: boolean) => void }) {
  const id = createUniqueId();
  return (
    <Row label={props.label} for={id} note={props.note}>
      <input
        id={id}
        class="ui-switch"
        type="checkbox"
        role="switch"
        checked={props.on}
        aria-checked={props.on}
        onChange={(e) => props.set(e.currentTarget.checked)}
      />
    </Row>
  );
}

function Sites(props: {
  list: SiteList;
  sites: Shortcut[];
  add: string;
  empty: string;
  edit: (edit: SiteEdit) => void;
}) {
  return (
    <>
      <ul class="sh-sites">
        <For each={props.sites} fallback={<li class="sh-quiet">{props.empty}</li>}>
          {(site) => (
            <li>
              <SiteMark url={site.url} title={site.title} />
              <span>{site.title}</span>
              <small>{siteName(site.url)}</small>
              <IconButton
                icon="edit"
                label={`Edit ${site.title}`}
                onClick={() => props.edit({ list: props.list, site })}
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
      <Button icon="plus" onClick={() => props.edit({ list: props.list })}>
        {props.add}
      </Button>
    </>
  );
}

function SearchSetting(props: { value: string }) {
  const id = createUniqueId();
  const known = () => ENGINES.find((e) => e.url === props.value);
  const [custom, setCustom] = createSignal(!known());
  const [draft, setDraft] = createSignal(props.value);
  const problem = () => searchUrlProblem(draft());
  return (
    <>
      <Row label="Search with" for={id}>
        <select
          id={id}
          class="ui-select"
          onChange={(e) => {
            const engine = ENGINES[Number(e.currentTarget.value)];
            setCustom(!engine);
            if (engine) {
              setDraft(engine.url);
              void saveSettings({ searchUrl: engine.url });
            }
          }}
        >
          <For each={ENGINES}>
            {(engine, i) => (
              <option value={i()} selected={!custom() && engine.url === props.value}>
                {engine.name}
              </option>
            )}
          </For>
          <option value="-1" selected={custom()}>
            Another address
          </option>
        </select>
      </Row>
      <Show when={custom()}>
        <div class="sh-form">
          <label for={`${id}-url`}>Search address</label>
          <input
            id={`${id}-url`}
            type="text"
            spellcheck={false}
            value={draft()}
            aria-invalid={problem() !== null}
            aria-describedby={`${id}-note`}
            onInput={(e) => setDraft(e.currentTarget.value)}
            onChange={() => {
              if (!problem()) void saveSettings({ searchUrl: draft() });
            }}
          />
          <p id={`${id}-note`} class={problem() ? "sh-problem" : "sh-quiet"}>
            {problem() ?? "%s is replaced with what you type."}
          </p>
        </div>
      </Show>
    </>
  );
}

function Content(props: { settings: Settings; edit: (edit: SiteEdit) => void }) {
  const suspend = createUniqueId();
  return (
    <div class="sh-settings">
      <section>
        <h3>Appearance</h3>
        <Row label="Theme">
          <Segmented
            label="Theme"
            value={props.settings.theme}
            options={[
              { value: "system", label: "Match Windows" },
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
            ]}
            onChange={(theme) => void saveSettings({ theme })}
          />
        </Row>
        <Row label="Greeting">
          <Segmented
            label="Greeting"
            value={props.settings.greeting}
            options={[
              { value: "sky", label: "Sky" },
              { value: "plain", label: "Plain grey" },
            ]}
            onChange={(greeting) => void saveSettings({ greeting })}
          />
        </Row>
        <Toggle
          label="Reduce transparency"
          note="Makes menus and floating controls solid."
          on={props.settings.reduceTransparency}
          set={(reduceTransparency) => void saveSettings({ reduceTransparency })}
        />
      </section>
      <LayoutSettings />
      <section>
        <h3>Browsing</h3>
        <SearchSetting value={props.settings.searchUrl} />
        <Row
          label="Put background tabs to sleep"
          for={suspend}
          note="Pauses them, and later frees their memory. A tab may reload when you return to it."
        >
          <select
            id={suspend}
            class="ui-select"
            onChange={(e) =>
              void saveSettings({ suspendAfterMinutes: Number(e.currentTarget.value) })
            }
          >
            <For
              each={
                SUSPEND.some(([m]) => m === props.settings.suspendAfterMinutes)
                  ? SUSPEND
                  : [
                      [
                        props.settings.suspendAfterMinutes,
                        `After ${props.settings.suspendAfterMinutes} minutes`,
                      ] as const,
                      ...SUSPEND,
                    ]
              }
            >
              {([minutes, label]) => (
                <option value={minutes} selected={minutes === props.settings.suspendAfterMinutes}>
                  {label}
                </option>
              )}
            </For>
          </select>
        </Row>
      </section>
      <section>
        <h3>New tab</h3>
        <Toggle
          label="Show the time"
          on={props.settings.showClock}
          set={(showClock) => void saveSettings({ showClock })}
        />
        <span>Shortcuts</span>
        <Sites
          list="shortcuts"
          sites={props.settings.shortcuts}
          add="Add shortcut"
          empty="No shortcuts yet."
          edit={props.edit}
        />
      </section>
      <section>
        <h3>Pinned sites</h3>
        <Sites
          list="pinnedSites"
          sites={props.settings.pinnedSites}
          add="Pin a site"
          empty="Pinned sites stay in the sidebar of every project."
          edit={props.edit}
        />
      </section>
    </div>
  );
}

/** Changes apply and save straight away. */
export function SettingsDialog(props: { open: boolean; onClose: () => void }) {
  const [edit, setEdit] = createSignal<SiteEdit | null>(null);
  return (
    <>
      <Dialog open={props.open} title="Settings" size="medium" onClose={() => props.onClose()}>
        <Show when={settings()}>{(s) => <Content settings={s()} edit={setEdit} />}</Show>
      </Dialog>
      <SiteDialog edit={edit()} onClose={() => setEdit(null)} />
    </>
  );
}
