/**
 * Small living example on Welcome step 1, built from Nagi's own UI pieces
 * (Segmented, Icon, tokens) rather than static feature cards.
 */
import { createSignal, Match, Switch } from "solid-js";
import { Button, Icon, Segmented } from "../../ui";

type DemoTab = "ask" | "research" | "build";

const TABS: { value: DemoTab; label: string; icon: "agent" | "research" | "build" }[] = [
  { value: "ask", label: "Ask", icon: "agent" },
  { value: "research", label: "Research", icon: "research" },
  { value: "build", label: "Build", icon: "build" },
];

export function WelcomeDemo() {
  const [tab, setTab] = createSignal<DemoTab>("ask");
  const [cited, setCited] = createSignal(false);
  const [source, setSource] = createSignal<"guide" | "surge">("guide");
  const [accepted, setAccepted] = createSignal(false);

  return (
    <section class="wl-demo" aria-label="Interactive preview of Nagi">
      <div class="wl-demo-bar">
        <Segmented label="Preview Nagi spaces" value={tab()} options={TABS} onChange={setTab} />
      </div>

      <Switch>
        <Match when={tab() === "ask"}>
          <div class="wl-demo-ask">
            <article class="wl-demo-page" aria-label="Example web page">
              <div class="wl-demo-url">
                <Icon name="lock" size={11} />
                <span>wrenmouth.harbour/guide</span>
              </div>
              <h2 class="wl-demo-serif">Crossing the sill</h2>
              <p>
                A stone sill lies across the harbour mouth.{" "}
                <mark class="wl-demo-mark" data-on={cited() ? "" : undefined}>
                  At 4.6 m or higher, boats drawing 1.5 m may cross from 1h30 before to 1h30 after
                  high water.
                </mark>
              </p>
            </article>
            <section class="wl-demo-chat" aria-label="Example Ask reply">
              <p class="wl-demo-user">When can a 1.5 m boat cross?</p>
              <p class="wl-demo-reply">
                On a 4.6 m high tide, the window runs 90 minutes either side of high water{" "}
                <button
                  type="button"
                  class="wl-demo-cite"
                  aria-pressed={cited()}
                  onClick={() => setCited((v) => !v)}
                >
                  1
                </button>
                .
              </p>
              <p class="wl-demo-hint">
                {cited() ? "Passage highlighted on the page." : "Select citation 1 to locate it."}
              </p>
            </section>
          </div>
        </Match>

        <Match when={tab() === "research"}>
          <div class="wl-demo-research">
            <fieldset class="wl-demo-sources" aria-label="Example sources">
              <button
                type="button"
                class="wl-demo-source"
                aria-pressed={source() === "guide"}
                onClick={() => setSource("guide")}
              >
                <Icon name="file" size={13} />
                <span>Harbour guide</span>
                <small>Read</small>
              </button>
              <button
                type="button"
                class="wl-demo-source"
                aria-pressed={source() === "surge"}
                onClick={() => setSource("surge")}
              >
                <Icon name="file" size={13} />
                <span>Storm surge notes</span>
                <small>Read</small>
              </button>
            </fieldset>
            <div class="wl-demo-note">
              <h2 class="wl-demo-serif">
                {source() === "guide" ? "Sill crossing rules" : "Weather effects"}
              </h2>
              <p>
                {source() === "guide"
                  ? "High water at 4.0 to 4.5 m opens a 45-minute window each side; below 4.0 m the sill stays closed."
                  : "A deep low pressure system can lift water levels by half a metre, so always trust the north pier gauge."}
              </p>
              <span class="wl-demo-saved">Kept in notebook with cited sources</span>
            </div>
          </div>
        </Match>

        <Match when={tab() === "build"}>
          <div class="wl-demo-build">
            <pre class="wl-demo-diff">
              <code>
                <span class="wl-diff-ctx"> 08:40 High water 4.8 m</span>
                {"\n"}
                <span class="wl-diff-add">+ Sill open 07:10 to 10:10</span>
              </code>
            </pre>
            <div class="wl-demo-preview">
              <div class="wl-demo-tide">
                <span>Mon 08:40 High 4.8 m</span>
                <span class="wl-demo-window" data-shown={accepted() ? "" : undefined}>
                  {accepted() ? "Sill open 07:10 to 10:10" : "Preview before accepting"}
                </span>
              </div>
              <Button
                kind={accepted() ? "quiet" : "primary"}
                onClick={() => setAccepted((v) => !v)}
              >
                {accepted() ? "Undo change" : "Accept change"}
              </Button>
            </div>
          </div>
        </Match>
      </Switch>
    </section>
  );
}
