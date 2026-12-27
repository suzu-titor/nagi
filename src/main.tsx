import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
// "standard" carries the optical size axis, so the large greeting gets its display cut.
import "@fontsource-variable/newsreader/standard.css";
import "./styles/base.css";
import { onCleanup, onMount, Show } from "solid-js";
import { render } from "solid-js/web";
import App from "./App";
import { openSettings } from "./features/settings";
import { CaptionButtons, type ShellPanes, useWindowFrame } from "./features/shell";
import { useAppearance } from "./features/themes/appearance";
import { UserDialogs } from "./features/users/Dialogs";
import { setUsers, users } from "./features/users/state";
import { Chooser } from "./features/users/Users";
import { onFirstPicture } from "./lib/first-picture";
import { call, on } from "./lib/ipc";
import { platform } from "./lib/platform";
import { setExtraWindows, setOwnWindow } from "./lib/windows";
import { showToast, ToastHost } from "./ui";

document.documentElement.dataset.platform = platform();

// Undefined means the real panes. The mock replaces those that need the native app.
let panes: Partial<ShellPanes> | undefined;

if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
  const [{ installMock }, { mockPanes }] = await Promise.all([
    import("./dev/mock"),
    import("./dev/panes"),
  ]);
  installMock();
  panes = mockPanes;
}

/** Shown instead of the app until someone has said who is here. */
function Opening() {
  useAppearance();
  useWindowFrame();
  onMount(() => {
    const closing = on("app:closing", () => void call("app_quit"));
    onCleanup(() => void closing.then((off) => off()));
    onFirstPicture(() => void call("user_change", { action: { kind: "asking" } }).catch(() => {}));
  });
  return (
    <>
      <Chooser />
      <CaptionButtons />
      <ToastHost />
    </>
  );
}

if ("__NAGI_INCOGNITO__" in window) {
  const { Incognito } = await import("./features/incognito/Incognito");
  render(() => <Incognito />, document.getElementById("root") as HTMLElement);
} else await openWorkspace();

async function openWorkspace() {
  // A window of its own for a tab or a mode knows what it is there for before it draws anything.
  const about = await call("window_about").catch(() => null);
  if (about) {
    setOwnWindow({ label: about.label, mode: about.mode });
    setExtraWindows(await call("window_list").catch(() => []));
  }
  // Without the list there is still the app, for the user whose folder is open.
  const list = await call("user_change", { action: { kind: "list" } }).catch(() => undefined);
  setUsers(list);
  render(
    () => (
      <>
        <Show when={about || !users()?.choose} fallback={<Opening />}>
          <App panes={panes} begin={about ?? undefined} />
        </Show>
        <UserDialogs />
      </>
    ),
    document.getElementById("root") as HTMLElement,
  );
  if (list?.repaired)
    showToast("The list of users was damaged and is repaired. Check the names.", {
      error: true,
      // Settings are not there while Nagi asks who is here.
      action: list.choose ? undefined : { label: "Show", run: () => openSettings("users") },
    });
}
