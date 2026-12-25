/**
 * The notebook on its own, with the mock backend. Development only.
 * Address options besides the mock's: ?w=420 sets the pane's width.
 */
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/newsreader/standard.css";
import "../styles/base.css";
import "../ui/ui.css";
import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { attachConversationEvents, showWorkspace } from "../features/conversation";
import { keepSelection, SaveToNotebook, saveToNotebook } from "../features/notebook";
import { Notebook } from "../features/notebook/Notebook";
import { openWorkspace, workspace } from "../lib/app-state";
import { flushAll } from "../lib/flush";
import { call } from "../lib/ipc";
import { MenuHost, showToast, ToastHost } from "../ui";
import { installMock } from "./mock";

const options = new URLSearchParams(location.search);
installMock();
document.documentElement.dataset.theme = options.get("theme") === "dark" ? "dark" : "light";

const [width, setWidth] = createSignal(Number(options.get("w")) || 0);
const [full, setFull] = createSignal(!width());

function Demo() {
  return (
    <div style={{ height: "100%", width: full() ? "100%" : `${width() || 480}px` }}>
      <Show when={workspace()?.id}>
        {(id) => (
          <Notebook
            workspaceId={id()}
            full={full()}
            onFull={setFull}
            onOpenUrl={(url) => showToast(`Would open ${url}`)}
            onBuild={() => showToast("Would go to Build")}
          />
        )}
      </Show>
      <SaveToNotebook />
      <MenuHost />
      <ToastHost />
    </div>
  );
}

const projects = await call("workspace_list");
const open = async (n: number) => {
  await flushAll();
  if (projects[n]) await openWorkspace(projects[n]);
  await showWorkspace();
};
await attachConversationEvents();
await open(0);
Object.assign(window, { demo: { open, setWidth, keepSelection, saveToNotebook } });
render(() => <Demo />, document.getElementById("root") as HTMLElement);
