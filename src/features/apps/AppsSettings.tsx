import { For, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import { Button } from "../../ui";
import { Choice, Group, Row, Toggle } from "../settings/parts";
import { saveSection } from "../shell/data";
import { keysOf } from "../shell/shortcuts";
import { arrangement } from "../shell/view";
import { apps, changeApp, removeApp, saveApps, setShown } from "./state";

const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** The Settings section for the application rail. */
export function AppsSettings() {
  return (
    <>
      <Group title="App rail" note="Messages, music and other sites beside your pages.">
        <Toggle
          label="Show the app rail"
          note={keysOf("appRail") && `${keysOf("appRail")} does the same.`}
          also="sidebar apps messenger"
          on={settings()?.apps.shown ?? apps().shown}
          set={setShown}
        />
        <Choice
          label="Side of the window"
          also="rail left right"
          value={arrangement().apps}
          options={[
            { value: "left", label: "Left" },
            { value: "right", label: "Right" },
          ]}
          set={(apps) => void saveSection("frame", { apps })}
        />
        <Toggle
          label="Hide until the mouse is at the edge"
          also="auto-hide rail"
          on={apps().autoHide}
          set={(autoHide) => void saveApps({ autoHide })}
        />
      </Group>
      <Show when={apps().items.length}>
        <Group
          title="Apps on the rail"
          note="Add more with the plus on the rail. Removing an app keeps you signed in to it."
        >
          {/* By id, so that changing an app keeps its controls, and with them the keyboard. */}
          <For each={apps().items.map((app) => app.id)}>
            {(id) => {
              const app = () => apps().items.find((a) => a.id === id);
              return (
                <Show when={app()}>
                  {(app) => (
                    <Row
                      label={app().title}
                      note={host(app().url)}
                      also="app notifications keep running background"
                    >
                      <div class="ap-settings">
                        <label>
                          <input
                            type="checkbox"
                            checked={app().notify}
                            onChange={(e) => changeApp(id, { notify: e.currentTarget.checked })}
                          />
                          Notifications
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={app().background}
                            onChange={(e) => changeApp(id, { background: e.currentTarget.checked })}
                          />
                          Keep running
                        </label>
                        <Button
                          kind="quiet"
                          aria-label={`Remove ${app().title}`}
                          onClick={() => removeApp(id)}
                        >
                          Remove
                        </Button>
                      </div>
                    </Row>
                  )}
                </Show>
              );
            }}
          </For>
        </Group>
      </Show>
    </>
  );
}
