import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
// "standard" carries the optical size axis, so the large greeting gets its display cut.
import "@fontsource-variable/newsreader/standard.css";
import "./styles/base.css";
import { onCleanup, onMount, Show } from "solid-js";
import { render } from "solid-js/web";
import App from "./App";
import { CaptionButtons, type ShellPanes, useWindowFrame } from "./features/shell";
import { setUsers, users } from "./features/users/state";
import { Chooser, UserDialogs } from "./features/users/Users";
import { call, on } from "./lib/ipc";
import { showToast, ToastHost } from "./ui";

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

function Opening() {
  useWindowFrame();
  onMount(() => {
    const listener = on("app:closing", () => void call("app_quit"));
    onCleanup(() => void listener.then((off) => off()));
    if (matchMedia("(prefers-color-scheme: dark)").matches)
      document.documentElement.dataset.theme = "dark";
  });
  return (
    <>
      <Chooser />
      <CaptionButtons />
      <ToastHost />
    </>
  );
}
const list = await call("user_change", { action: { kind: "list" } });
setUsers(list);
render(
  () => (
    <>
      <Show when={!users()?.choose} fallback={<Opening />}>
        <App panes={panes} />
      </Show>
      <UserDialogs />
    </>
  ),
  document.getElementById("root") as HTMLElement,
);
if (list.repaired)
  showToast(
    "Nagi rebuilt the user list from the folders it found. You can rename recovered users in Settings.",
  );
