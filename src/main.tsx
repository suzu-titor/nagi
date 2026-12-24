import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
// "standard" carries the optical size axis, so the large greeting gets its display cut.
import "@fontsource-variable/newsreader/standard.css";
import "./styles/base.css";
import { render } from "solid-js/web";
import App from "./App";
import type { ShellPanes } from "./features/shell";

const nothing = () => null;
let panes: ShellPanes = {
  browser: nothing,
  preview: nothing,
  notebook: nothing,
  agent: nothing,
  review: nothing,
  files: nothing,
  editor: nothing,
  terminal: nothing,
};

if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
  const [{ installMock }, { mockPanes }] = await Promise.all([
    import("./dev/mock"),
    import("./dev/panes"),
  ]);
  installMock();
  panes = mockPanes;
}

render(() => <App panes={panes} />, document.getElementById("root") as HTMLElement);
