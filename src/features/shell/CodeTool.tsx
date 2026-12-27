import { session } from "../../lib/app-state";
import { Keep } from "./parts";
import type { ShellPanes } from "./types";

/** Files and Editor. With room for both, the files sit beside the editor. */
export function CodeTool(props: {
  panes: ShellPanes;
  shown: boolean;
  beside: boolean;
  tool?: "files" | "editor";
}) {
  const active = () => props.tool ?? session.buildTool;
  const files = () =>
    props.shown && (active() === "files" || (active() === "editor" && props.beside));
  const editor = () =>
    props.shown && (active() === "editor" || (active() === "files" && props.beside));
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
