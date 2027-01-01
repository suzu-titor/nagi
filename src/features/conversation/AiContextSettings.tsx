import { createSignal, createUniqueId, For, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import { AI, type SiteAccess, siteOf } from "../../lib/prefs/ai";
import { Button, IconButton } from "../../ui";
import { Choice, Group, Row, Toggle } from "../settings/parts";
import { siteUrl } from "../shell/sites";
import { saveAi, setAccess } from "./read";
import "./settings.css";

const EVERY = [
  { value: "ask", label: "Add when I ask about them" },
  { value: "always", label: "Add to every question" },
] as const;
const ACCESS = [...EVERY, { value: "never", label: "Never read them" }] as const;

/** The settings about which pages go along with a message. */
export function AiContextSettings() {
  const ai = () => settings()?.ai ?? AI;
  const sites = () => Object.keys(ai().sites).sort();
  const [address, setAddress] = createSignal("");
  const [problem, setProblem] = createSignal(false);
  const id = createUniqueId();
  const add = (e: SubmitEvent) => {
    e.preventDefault();
    const site = siteOf(siteUrl(address()) ?? "");
    setProblem(!site);
    if (!site) return;
    // Someone who names a site here most likely wants it left alone.
    if (!ai().sites[site]) void setAccess(site, "never");
    setAddress("");
  };
  return (
    <>
      <Group title="Pages beside a question">
        <Choice
          label="Pages you have open"
          also="context tab attach automatic always"
          note="Banks, mail, messages, health and sign-in pages are only added when you ask about them, unless you choose otherwise for that site."
          value={ai().pages}
          options={EVERY}
          set={(pages) => void saveAi({ pages })}
        />
        <Toggle
          label="Use selected text"
          also="selection highlight explain this"
          note="With text selected on the page, “Explain this” is about that text."
          on={ai().useSelection}
          set={(useSelection) => void saveAi({ useSelection })}
        />
        <Toggle
          label="Look things up on the web"
          also="search internet online browse google sources"
          note="When a question needs it, Nagi searches with your search engine and reads a few pages without your sign-ins. The conversation shows what it searched for."
          on={ai().lookUp}
          set={(lookUp) => void saveAi({ lookUp })}
        />
      </Group>
      <Group
        title="Sites with a choice of their own"
        note="A choice for a site also covers its subdomains. Nagi never reads a site you turn off."
      >
        <For each={sites()}>
          {(site) => (
            <Row label={site} also="site permission never always">
              <select
                class="ui-select"
                aria-label={`Pages on ${site}`}
                onChange={(e) =>
                  void setAccess(site, ACCESS[e.currentTarget.selectedIndex]?.value as SiteAccess)
                }
              >
                <For each={ACCESS}>
                  {(o) => <option selected={o.value === ai().sites[site]}>{o.label}</option>}
                </For>
              </select>
              <IconButton
                icon="close"
                size={14}
                label={`Remove the choice for ${site}`}
                onClick={() => void setAccess(site, null)}
              />
            </Row>
          )}
        </For>
        <Row
          label="Add a site"
          for={id}
          note={
            <Show when={problem()}>
              <span role="alert">Write an address like example.com.</span>
            </Show>
          }
        >
          <form class="cv-add-site" onSubmit={add}>
            <input
              id={id}
              class="ui-field"
              type="text"
              placeholder="example.com"
              aria-invalid={problem()}
              value={address()}
              onInput={(e) => {
                setAddress(e.currentTarget.value);
                setProblem(false);
              }}
            />
            <Button type="submit" disabled={!address().trim()}>
              Add
            </Button>
          </form>
        </Row>
      </Group>
    </>
  );
}
