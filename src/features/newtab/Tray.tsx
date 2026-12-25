/** The floating panel of edit mode: widgets, backdrop, layouts and the chosen widget. */
import { createEffect, createSignal, For, Match, on, onMount, Show, Switch } from "solid-js";
import { WIDGETS } from "../../lib/prefs/newtab";
import { Button, Icon, Segmented } from "../../ui";
import { BackdropSettings } from "./BackdropSettings";
import { LayoutSettings } from "./LayoutSettings";
import { addWidget, removeWidget, TITLES, widgetOf, widgets } from "./model";
import { WidgetSettings } from "./WidgetSettings";

export type Part = "widgets" | "backdrop" | "layouts" | "widget";

export function Tray(props: {
  part: Part;
  onPart: (part: Part) => void;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** Which side it keeps to, away from the chosen widget. */
  side: "start" | "end";
  onDone: () => void;
}) {
  let root!: HTMLElement;
  const chosen = () => widgets().find((w) => w.id === props.selected);
  const part = () => (props.part === "widget" && !chosen() ? "widgets" : props.part);
  const [folded, setFolded] = createSignal(false);
  createEffect(
    on(
      () => [props.part, props.selected],
      () => setFolded(false),
      { defer: true },
    ),
  );
  onMount(() => root.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());

  return (
    <aside ref={root} class="nt-tray" aria-label="Customize new tab" data-side={props.side}>
      <header>
        <Segmented
          label="What to change"
          value={part()}
          options={[
            { value: "widgets", label: "Widgets" },
            { value: "backdrop", label: "Backdrop" },
            { value: "layouts", label: "Layouts" },
          ]}
          onChange={(next) => {
            props.onSelect(null);
            props.onPart(next);
          }}
        />
        <Button class="nt-done" onClick={() => props.onDone()}>
          Done
        </Button>
      </header>
      <Show when={part() === "widget" && chosen()}>
        {(w) => (
          <div class="nt-tray-title">
            <button
              type="button"
              class="ui-icon-button"
              aria-label="Back to all widgets"
              title="Back to all widgets"
              onClick={() => {
                props.onSelect(null);
                props.onPart("widgets");
              }}
            >
              <Icon name="back" size={14} />
            </button>
            <h2>{TITLES[w().kind]}</h2>
          </div>
        )}
      </Show>
      <div class="nt-tray-body" data-folded={folded() ? "" : undefined}>
        <Switch>
          <Match when={part() === "widgets"}>
            <ul class="nt-kinds" aria-label="Widgets">
              <For each={WIDGETS}>
                {(kind) => (
                  <li>
                    <Show
                      when={widgetOf(kind)}
                      fallback={
                        <>
                          <span>{TITLES[kind]}</span>
                          <Button
                            kind="quiet"
                            icon="plus"
                            aria-label={`Add ${TITLES[kind]}`}
                            onClick={() => addWidget(kind)}
                          >
                            Add
                          </Button>
                        </>
                      }
                    >
                      {(known) => (
                        <>
                          <button
                            type="button"
                            class="nt-row"
                            aria-label={`${TITLES[kind]} options`}
                            onClick={() => {
                              props.onSelect(known().id);
                              props.onPart("widget");
                            }}
                          >
                            <Icon name="check" size={14} />
                            <span>{TITLES[kind]}</span>
                          </button>
                          <Button
                            kind="quiet"
                            aria-label={`Remove ${TITLES[kind]}`}
                            onClick={() => removeWidget(known().id)}
                          >
                            Remove
                          </Button>
                        </>
                      )}
                    </Show>
                  </li>
                )}
              </For>
            </ul>
          </Match>
          <Match when={part() === "backdrop"}>
            <BackdropSettings />
          </Match>
          <Match when={part() === "layouts"}>
            <LayoutSettings />
          </Match>
          <Match when={part() === "widget"}>
            <Show when={chosen()} keyed>
              {(w) => <WidgetSettings widget={widgets().find((x) => x.id === w.id) ?? w} />}
            </Show>
          </Match>
        </Switch>
      </div>
    </aside>
  );
}
