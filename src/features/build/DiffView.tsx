import { createMemo, For, Show } from "solid-js";
import { Icon } from "../../ui";
import { type DiffFile, parseDiff } from "./diff";
import "./diff.css";

const SIGN = { add: "+", remove: "−", same: "", note: "" } as const;
const LABEL = { added: "New", deleted: "Deleted", modified: "" } as const;

export function DiffView(props: {
  diff: string;
  /** Adds a checkbox to every file. */
  chosen?: Set<string>;
  onChoose?: (path: string, chosen: boolean) => void;
  /** Files start closed, so a long change can be taken in as a list first. */
  closed?: boolean;
  /** Something to know about a file, shown under its name. */
  note?: (path: string) => string | null;
}) {
  const files = createMemo<DiffFile[]>(() => parseDiff(props.diff));
  const count = (f: DiffFile, kind: "add" | "remove") =>
    f.hunks.reduce((n, h) => n + h.lines.filter((l) => l.kind === kind).length, 0);
  return (
    <div class="diff">
      <For each={files()}>
        {(file) => (
          <details open={!props.closed}>
            <summary>
              <Icon name="right" size={12} />
              <Show when={props.chosen}>
                <input
                  type="checkbox"
                  aria-label={`Include ${file.path}`}
                  checked={props.chosen?.has(file.path)}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => props.onChoose?.(file.path, e.currentTarget.checked)}
                />
              </Show>
              <span class="diff-path" title={file.path}>
                {file.path}
              </span>
              <span class="diff-count">
                {LABEL[file.change]} <ins>+{count(file, "add")}</ins>
                <del>−{count(file, "remove")}</del>
              </span>
              <Show when={props.note?.(file.path)}>{(text) => <em>{text()}</em>}</Show>
            </summary>
            <Show when={file.binary}>
              <p class="diff-hunk">Binary file, not shown.</p>
            </Show>
            <div class="diff-lines">
              <For each={file.hunks}>
                {(hunk) => (
                  <table>
                    <caption class="diff-hunk">{hunk.heading || "Changed lines"}</caption>
                    <tbody>
                      <For each={hunk.lines}>
                        {(line) => (
                          <tr data-kind={line.kind}>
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
    </div>
  );
}
