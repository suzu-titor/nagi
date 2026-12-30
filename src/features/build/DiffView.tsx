import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Icon } from "../../ui";
import {
  type DiffFile,
  type DiffFindHit,
  type DiffLine,
  fileTree,
  type LineComment,
  paint,
  parseDiff,
  type TreeNode,
  wordsOf,
} from "./diff";
import "./diff.css";

const SIGN = { add: "+", remove: "−", same: "", note: "" } as const;
const LABEL = { added: "New", deleted: "Deleted", modified: "" } as const;
/** A lock file can have tens of thousands of lines. Nobody reads them all at once. */
const STEP = 400;

const count = (f: DiffFile, kind: "add" | "remove") =>
  f.hunks.reduce((n, h) => n + h.lines.filter((l) => l.kind === kind).length, 0);

function Painted(props: { text: string; words?: { text: string; changed: boolean }[] }) {
  return (
    <Show
      when={props.words}
      fallback={
        <For each={paint(props.text)}>
          {(p) => <span data-paint={p.kind || undefined}>{p.text}</span>}
        </For>
      }
    >
      {(words) => (
        <For each={words()}>
          {(w) => (
            <span data-word={w.changed ? "" : undefined}>
              <For each={paint(w.text)}>
                {(p) => <span data-paint={p.kind || undefined}>{p.text}</span>}
              </For>
            </span>
          )}
        </For>
      )}
    </Show>
  );
}

function Lines(props: {
  file: DiffFile;
  split: boolean;
  comments: LineComment[];
  onPick?: (path: string, line: DiffLine, shift: boolean) => void;
  picked?: { path: string; from: number; to: number; side: "old" | "new" } | null;
  findQuery?: string;
  activeHit?: DiffFindHit | null;
}) {
  const [most, setMost] = createSignal(STEP);
  const total = () => props.file.hunks.reduce((n, h) => n + h.lines.length, 0);
  const shown = createMemo(() => {
    let room = most();
    return props.file.hunks.flatMap((h, hunkIndex) => {
      if (room <= 0) return [];
      const lines = h.lines.slice(0, room);
      room -= lines.length;
      return [{ heading: h.heading, lines, hunkIndex }];
    });
  });
  const needle = () => props.findQuery?.trim().toLowerCase() ?? "";
  const isFindHit = (line: DiffLine) => {
    const q = needle();
    return q.length > 0 && line.text.toLowerCase().includes(q);
  };
  const isActiveHit = (hunkIndex: number, lineIndex: number) =>
    props.activeHit?.path === props.file.path &&
    props.activeHit.hunkIndex === hunkIndex &&
    props.activeHit.lineIndex === lineIndex;
  const paired = (lines: DiffLine[]) => {
    const out: { left?: DiffLine; right?: DiffLine }[] = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      if (line.kind === "remove" && lines[i + 1]?.kind === "add") {
        out.push({ left: line, right: lines[i + 1] });
        i++;
      } else if (line.kind === "remove") out.push({ left: line });
      else if (line.kind === "add") out.push({ right: line });
      else out.push({ left: line, right: line });
    }
    return out;
  };
  const inPick = (line: DiffLine) => {
    const p = props.picked;
    if (!p || p.path !== props.file.path) return false;
    const n = p.side === "old" ? line.oldLine : line.newLine;
    return n !== null && n >= p.from && n <= p.to;
  };
  const notes = (line: DiffLine) =>
    props.comments.filter((c) => {
      if (c.path !== props.file.path) return false;
      const n = c.side === "old" ? line.oldLine : line.newLine;
      return n !== null && n >= c.from && n <= c.to;
    });
  return (
    <>
      <div class="diff-lines" data-split={props.split ? "" : undefined}>
        <For each={shown()}>
          {(hunk) => (
            <table>
              <caption class="diff-hunk">{hunk.heading || "Changed lines"}</caption>
              <tbody>
                <Show
                  when={props.split}
                  fallback={
                    <For each={hunk.lines}>
                      {(line, i) => {
                        const prev = hunk.lines[i() - 1];
                        const words =
                          line.kind === "add" && prev?.kind === "remove"
                            ? wordsOf(prev.text, line.text).next
                            : line.kind === "remove" && hunk.lines[i() + 1]?.kind === "add"
                              ? wordsOf(line.text, hunk.lines[i() + 1]?.text ?? "").old
                              : undefined;
                        return (
                          <>
                            <tr
                              data-kind={line.kind}
                              data-pick={inPick(line) ? "" : undefined}
                              data-find-hit={isFindHit(line) ? "" : undefined}
                              data-find-current={isActiveHit(hunk.hunkIndex, i()) ? "" : undefined}
                              tabindex={props.onPick ? 0 : undefined}
                              onClick={(e) => props.onPick?.(props.file.path, line, e.shiftKey)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === "c") {
                                  e.preventDefault();
                                  props.onPick?.(props.file.path, line, e.shiftKey);
                                }
                              }}
                            >
                              <td>{line.oldLine}</td>
                              <td>{line.newLine}</td>
                              <td>{SIGN[line.kind]}</td>
                              <td>
                                <Painted text={line.text} words={words} />
                              </td>
                            </tr>
                            <For each={notes(line)}>
                              {(c) => (
                                <tr class="diff-note">
                                  <td colspan={4}>{c.text}</td>
                                </tr>
                              )}
                            </For>
                          </>
                        );
                      }}
                    </For>
                  }
                >
                  <For each={paired(hunk.lines)}>
                    {(pair) => {
                      const words =
                        pair.left?.kind === "remove" && pair.right?.kind === "add"
                          ? wordsOf(pair.left.text, pair.right.text)
                          : null;
                      return (
                        <tr
                          data-kind={pair.right?.kind ?? pair.left?.kind}
                          tabindex={props.onPick ? 0 : undefined}
                          onClick={(e) => {
                            const line = pair.right ?? pair.left;
                            if (line) props.onPick?.(props.file.path, line, e.shiftKey);
                          }}
                        >
                          <td>{pair.left?.oldLine}</td>
                          <td data-kind={pair.left?.kind}>
                            {pair.left ? (
                              <Painted text={pair.left.text} words={words?.old} />
                            ) : null}
                          </td>
                          <td>{pair.right?.newLine}</td>
                          <td data-kind={pair.right?.kind}>
                            {pair.right ? (
                              <Painted text={pair.right.text} words={words?.next} />
                            ) : null}
                          </td>
                        </tr>
                      );
                    }}
                  </For>
                </Show>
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

function Tree(props: {
  nodes: TreeNode[];
  current: string | null;
  onPick: (path: string) => void;
}) {
  return (
    <ul class="diff-tree">
      <For each={props.nodes}>
        {(node) => (
          <li>
            <Show
              when={node.folder}
              fallback={
                <button
                  type="button"
                  data-current={props.current === node.path ? "" : undefined}
                  onClick={() => props.onPick(node.path)}
                >
                  {node.name}
                </button>
              }
            >
              <span>{node.name}</span>
              <Tree nodes={node.children} current={props.current} onPick={props.onPick} />
            </Show>
          </li>
        )}
      </For>
    </ul>
  );
}

export function DiffView(props: {
  diff: string;
  chosen?: Set<string>;
  onChoose?: (path: string, chosen: boolean) => void;
  closed?: boolean;
  note?: (path: string) => string | null;
  split?: boolean;
  wrap?: boolean;
  tree?: boolean;
  comments?: LineComment[];
  onComment?: (path: string, line: DiffLine, shift: boolean) => void;
  picked?: { path: string; from: number; to: number; side: "old" | "new" } | null;
  findQuery?: string;
  activeHit?: DiffFindHit | null;
}) {
  let rootEl!: HTMLDivElement;
  const files = createMemo<DiffFile[]>(() => parseDiff(props.diff));
  const fold = () => !!props.closed;
  const [current, setCurrent] = createSignal<string | null>(null);
  createEffect(() => {
    const hit = props.activeHit;
    if (!hit || !rootEl) return;
    requestAnimationFrame(() => {
      rootEl
        .querySelector<HTMLElement>("tr[data-find-current]")
        ?.scrollIntoView({ block: "center" });
    });
  });
  const jump = (path: string) => {
    setCurrent(path);
    document.getElementById(`diff-${path}`)?.scrollIntoView({ block: "start" });
  };
  const changes = () => [
    ...document.querySelectorAll<HTMLElement>(
      ".diff tr[data-kind=add], .diff tr[data-kind=remove]",
    ),
  ];
  const step = (dir: 1 | -1) => {
    const rows = changes();
    if (!rows.length) return;
    const at = rows.findIndex((r) => r.matches(":focus, [data-here]"));
    const next = rows[(at + dir + rows.length) % rows.length];
    for (const r of rows) r.removeAttribute("data-here");
    next?.setAttribute("data-here", "");
    next?.scrollIntoView({ block: "center" });
    next?.focus();
  };
  onMount(() => {
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return;
      if (e.key === "F7" || (e.key === "n" && !e.ctrlKey && !e.metaKey)) {
        e.preventDefault();
        step(e.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener("keydown", key);
    onCleanup(() => window.removeEventListener("keydown", key));
  });
  return (
    <div
      ref={rootEl}
      class="diff"
      data-choose={props.chosen ? "" : undefined}
      data-tree={props.tree ? "" : undefined}
      data-wrap={props.wrap ? "" : undefined}
    >
      <Show when={props.tree && files().length > 0}>
        <Tree nodes={fileTree(files().map((f) => f.path))} current={current()} onPick={jump} />
      </Show>
      <div class="diff-files">
        <For each={files()}>
          {(file) => {
            const [open, setOpen] = createSignal(!fold());
            const hasHit = () => props.activeHit?.path === file.path;
            const isOpen = () => hasHit() || (!props.closed && open());
            return (
              <div class="diff-file" id={`diff-${file.path}`}>
                <Show when={props.chosen}>
                  <input
                    type="checkbox"
                    aria-label={`Include ${file.path}`}
                    checked={props.chosen?.has(file.path)}
                    onChange={(e) => props.onChoose?.(file.path, e.currentTarget.checked)}
                  />
                </Show>
                <details open={isOpen()} onToggle={(e) => setOpen(e.currentTarget.open)}>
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
                  <Show when={isOpen()}>
                    <Show
                      when={!file.binary}
                      fallback={<p class="diff-hunk">Binary file, not shown.</p>}
                    >
                      <Lines
                        file={file}
                        split={!!props.split}
                        comments={props.comments ?? []}
                        onPick={props.onComment}
                        picked={props.picked}
                        findQuery={props.findQuery}
                        activeHit={props.activeHit}
                      />
                    </Show>
                  </Show>
                </details>
              </div>
            );
          }}
        </For>
      </div>
    </div>
  );
}
