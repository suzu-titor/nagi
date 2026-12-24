import { createMemo, createSignal, For, Show } from "solid-js";
import { Icon } from "../../ui";
import { type DiffFile, parseDiff } from "./diff";
import "./diff.css";

const SIGN = { add: "+", remove: "−", same: "", note: "" } as const;
const LABEL = { added: "New", deleted: "Deleted", modified: "" } as const;
/** A lock file can have tens of thousands of lines. Nobody reads them all at once. */
const STEP = 400;

const count = (f: DiffFile, kind: "add" | "remove") =>
  f.hunks.reduce((n, h) => n + h.lines.filter((l) => l.kind === kind).length, 0);

/** The lines of one file, a few hundred at a time. */
function Lines(props: { file: DiffFile }) {
  const [most, setMost] = createSignal(STEP);
  const total = () => props.file.hunks.reduce((n, h) => n + h.lines.length, 0);
  const shown = createMemo(() => {
    let room = most();
    return props.file.hunks.flatMap((h) => {
      if (room <= 0) return [];
      const lines = h.lines.slice(0, room);
      room -= lines.length;
      return [{ heading: h.heading, lines }];
    });
  });
  return (
    <>
      <div class="diff-lines">
        <For each={shown()}>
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
      <Show when={total() > most()}>
        <button type="button" class="diff-more" onClick={() => setMost((n) => n + STEP * 5)}>
          Show more of {total().toLocaleString()} lines
        </button>
      </Show>
    </>
  );
}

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
  return (
    <div class="diff" data-choose={props.chosen ? "" : undefined}>
      <For each={files()}>
        {(file) => {
          const [open, setOpen] = createSignal(!props.closed);
          return (
            <div class="diff-file">
              {/* Beside the row and not in it, so each has its own key and name. */}
              <Show when={props.chosen}>
                <input
                  type="checkbox"
                  aria-label={`Include ${file.path}`}
                  checked={props.chosen?.has(file.path)}
                  onChange={(e) => props.onChoose?.(file.path, e.currentTarget.checked)}
                />
              </Show>
              <details open={open()} onToggle={(e) => setOpen(e.currentTarget.open)}>
                <summary>
                  <Icon name="right" size={12} />
                  <span class="diff-path" title={file.path}>
                    {file.path}
                  </span>
                  <span class="diff-count">
                    {LABEL[file.change]} <ins>+{count(file, "add")}</ins>
                    <del>−{count(file, "remove")}</del>
                  </span>
                  <Show when={props.note?.(file.path)}>{(text) => <em>{text()}</em>}</Show>
                </summary>
                <Show when={open()}>
                  <Show
                    when={!file.binary}
                    fallback={<p class="diff-hunk">Binary file, not shown.</p>}
                  >
                    <Lines file={file} />
                  </Show>
                </Show>
              </details>
            </div>
          );
        }}
      </For>
    </div>
  );
}
