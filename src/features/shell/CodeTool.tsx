import { session } from "../../lib/app-state";
import { Keep } from "./parts";
import type { ShellPanes } from "./types";

/** Files and Editor. With room for both, the files sit beside the editor. */
export function CodeTool(props: { panes: ShellPanes; shown: boolean; beside: boolean }) {
  const files = () =>
    props.shown &&
    (session.buildTool === "files" || (session.buildTool === "editor" && props.beside));
  const editor = () =>
    props.shown &&
    (session.buildTool === "editor" || (session.buildTool === "files" && props.beside));
  return (
    <div class="bw-code" data-beside={props.beside ? "" : undefined}>
      <Keep when={files()}>
        <div class="bw-files">
          <props.panes.files />
        </div>
      </Keep>
      <Keep when={editor()}>
        <props.panes.editor />
      </Keep>
    </div>
  );
}
