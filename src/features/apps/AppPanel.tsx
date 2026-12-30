import { Show } from "solid-js";
import type { PermissionKind } from "../../lib/commands/system";
import { call } from "../../lib/ipc";
import { Button, IconButton, openMenu } from "../../ui";
import { BrowserPane, type Surface } from "../browser";
import { AppMark } from "./AppMark";
import { appMenu } from "./menu";
import {
  answer,
  appById,
  askOf,
  changeApp,
  closePanel,
  live,
  popOut,
  reloadApp,
  synced,
} from "./state";

/** An app's page, placed by the same pane that places a tab's. */
const APP: Surface = {
  // The core has to know an app before it can show it.
  show: async (id, bounds, under) => {
    await synced();
    return call("apps_open", { id, bounds, under });
  },
  move: (id, bounds) => call("apps_bounds", { id, bounds }),
  hide: (id) => call("apps_hide", { id }),
  // Before it is ready the picture would be of an empty page.
  snapshot: async (id) => (live[id]?.ready ? call("apps_snapshot", { id }) : null),
  reload: (id) => call("apps_reload", { id }),
  page: (id) => live[id],
};

const WANTS: Record<PermissionKind, string> = {
  camera: "use your camera",
  microphone: "use your microphone",
  location: "know your location",
  notifications: "show notifications",
  clipboard: "read your clipboard",
  popups: "open pop-up windows",
  sensors: "use your device's sensors",
  autoDownloads: "download several files",
  fileReadWrite: "change files on this computer",
  autoplay: "play sound and video by itself",
  localFonts: "see the fonts on this computer",
  midi: "use your MIDI devices",
  windowManagement: "see and place windows on your screens",
};

const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export function AppPanel(props: { id: string }) {
  const app = () => appById(props.id);
  const page = () => live[props.id];
  return (
    <Show when={app()}>
      {(app) => (
        <>
          <header class="ap-bar">
            <Show when={page()?.loading} fallback={<AppMark app={app()} size={16} />}>
              <span class="sb-loading" role="img" aria-label="Loading" />
            </Show>
            <h2>{app().title}</h2>
            <IconButton
              icon="back"
              label="Back"
              keys="Alt+Left"
              disabled={!page()?.canGoBack}
              onClick={() => void call("apps_back", { id: props.id }).catch(() => {})}
            />
            <IconButton
              icon="reload"
              label="Reload"
              disabled={!page()?.live}
              onClick={() => reloadApp(props.id)}
            />
            <Show when={page()?.audible || app().muted}>
              <IconButton
                icon={app().muted ? "muted" : "sound"}
                label={app().muted ? "Turn sound on" : "Mute sound"}
                onClick={() => changeApp(props.id, { muted: !app().muted })}
              />
            </Show>
            <IconButton
              icon="pin"
              label="Stay open beside the page"
              pressed={app().pinned}
              onClick={() => changeApp(props.id, { pinned: !app().pinned })}
            />
            <IconButton
              icon="popout"
              label="Open in its own window"
              onClick={() => popOut(props.id)}
            />
            <IconButton
              icon="more"
              label={`More for ${app().title}`}
              aria-haspopup="menu"
              onClick={(e) => openMenu(e.currentTarget, app().title, appMenu(app()), "end")}
            />
            <IconButton icon="close" label="Close panel" onClick={closePanel} />
          </header>
          <Show when={askOf(props.id)}>
            {(ask) => (
              <div class="ap-ask" role="alert">
                <p>
                  {host(ask().origin)} wants to {WANTS[ask().kind] ?? "use a device feature"}.
                </p>
                <Button kind="primary" onClick={() => void answer(props.id, true, false)}>
                  Allow once
                </Button>
                <Button onClick={() => void answer(props.id, true, true)}>Always allow</Button>
                <Button kind="quiet" onClick={() => void answer(props.id, false, false)}>
                  Don't allow
                </Button>
              </div>
            )}
          </Show>
          <div class="ap-page">
            <BrowserPane tabId={props.id} surface={APP}>
              <Show when={!page()?.ready}>
                <div class="ap-wait" role="status">
                  <AppMark app={app()} size={28} />
                  <p>Opening {app().title}</p>
                  <small>The first time takes a little longer.</small>
                </div>
              </Show>
            </BrowserPane>
          </div>
        </>
      )}
    </Show>
  );
}
