import { createMemo, For, Show } from "solid-js";
import { type DiffFile, parseDiff } from "./diff";

const SIGN = { add: "+", remove: "−", same: "", note: "" } as const;
const LABEL = { added: "New", deleted: "Deleted", modified: "Changed" } as const;

export function DiffView(props: {
  diff: string;
  /** Adds a checkbox to every file. */
  chosen?: Set<string>;
  onChoose?: (path: string, chosen: boolean) => void;
}) {
  const files = createMemo<DiffFile[]>(() => parseDiff(props.diff));
  const count = (f: DiffFile, kind: "add" | "remove") =>
    f.hunks.reduce((n, h) => n + h.lines.filter((l) => l.kind === kind).length, 0);
  return (
    <For each={files()}>
      {(file) => (
        <details class="build-diff" open>
          <summary>
            <Show when={props.chosen}>
              <input
                type="checkbox"
                aria-label={`Include ${file.path}`}
                checked={props.chosen?.has(file.path)}
                onChange={(e) => props.onChoose?.(file.path, e.currentTarget.checked)}
              />
            </Show>
            <span class="build-path">{file.path}</span>
            <span class="build-count">
              {LABEL[file.change]} <ins>+{count(file, "add")}</ins>{" "}
              <del>−{count(file, "remove")}</del>
            </span>
          </summary>
          <Show when={file.binary}>
            <p class="build-hunk">Binary file, not shown.</p>
          </Show>
          <div class="build-lines">
            <For each={file.hunks}>
              {(hunk) => (
                <table>
                  <caption class="build-hunk">{hunk.heading || "Changed lines"}</caption>
                  <tbody>
                    <For each={hunk.lines}>
                      {(line) => (
                        <tr class={`build-${line.kind}`}>
                          <td>{line.oldLine}</td>
                          <td>{line.newLine}</td>
                          <td>{SIGN[line.kind]}</td>
                          <td>{line.text}</td>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              )}
            </For>
          </div>
        </details>
      )}
    </For>
  );
}
