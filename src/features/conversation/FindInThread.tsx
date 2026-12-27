import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import type { AgentRun } from "../../lib/contracts";
import { IconButton } from "../../ui";

export interface ThreadMatch {
  runId: string;
  runIndex: number;
  /** Which occurrence inside this run's visible text, 0-based. */
  occurrence: number;
}

/** Collects searchable text from a run in display order. */
function runText(run: AgentRun): string {
  const parts = [run.text];
  for (const item of run.transcript) {
    if (item.kind === "text") parts.push(item.text);
    else if (item.kind === "tool") parts.push(item.name, item.detail);
    else if (item.kind === "step") {
      parts.push(item.name, item.detail);
      if (item.output) parts.push(item.output);
    } else if (item.kind === "tasks") {
      for (const t of item.items) parts.push(t.text);
    } else if (item.kind === "plan") parts.push(item.text);
  }
  return parts.join("\n");
}

/** Finds all case-insensitive occurrences of `query` across every run. */
export function findMatches(runs: readonly AgentRun[], rawQuery: string): ThreadMatch[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];
  const out: ThreadMatch[] = [];
  for (let runIndex = 0; runIndex < runs.length; runIndex += 1) {
    const run = runs[runIndex] as AgentRun;
    const hay = runText(run).toLowerCase();
    let pos = 0;
    let occurrence = 0;
    while (true) {
      const at = hay.indexOf(query, pos);
      if (at < 0) break;
      out.push({ runId: run.id, runIndex, occurrence });
      occurrence += 1;
      pos = at + query.length;
      if (out.length >= 2_000) return out;
    }
  }
  return out;
}

/** Paints matches in the rendered DOM via CSS Custom Highlight API when available. */
function paintHighlights(
  root: HTMLElement | null,
  query: string,
  active: ThreadMatch | null,
): void {
  const css = globalThis.CSS as unknown as {
    highlights?: Map<string, unknown>;
  };
  if (!css?.highlights || typeof Highlight === "undefined") return;
  css.highlights.delete("nagi-find");
  css.highlights.delete("nagi-find-current");
  const needle = query.trim().toLowerCase();
  if (!root || !needle) return;

  const all: Range[] = [];
  const current: Range[] = [];
  const runs = root.querySelectorAll<HTMLElement>(".cv-run[data-run-id]");
  for (const el of runs) {
    const runId = el.dataset.runId ?? "";
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let seen = 0;
    let node = walker.nextNode();
    while (node) {
      const text = (node.textContent ?? "").toLowerCase();
      let from = 0;
      while (true) {
        const idx = text.indexOf(needle, from);
        if (idx < 0) break;
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + needle.length);
        all.push(range);
        if (active && active.runId === runId && seen === active.occurrence) {
          current.push(range);
        }
        seen += 1;
        from = idx + needle.length;
      }
      node = walker.nextNode();
    }
  }
  if (all.length) css.highlights.set("nagi-find", new Highlight(...all));
  if (current.length) css.highlights.set("nagi-find-current", new Highlight(...current));
}

/**
 * Floating find bar inside a Build conversation (Ctrl+F). Searches across all turns
 * (even outside a virtualized window), highlights matches, and jumps to the active one.
 */
export function FindInThread(props: {
  runs: () => readonly AgentRun[];
  scroller: () => HTMLElement | null;
  onJump: (runId: string, runIndex: number) => void;
  onClose: () => void;
}) {
  let input!: HTMLInputElement;
  const [query, setQuery] = createSignal("");
  const [index, setIndex] = createSignal(0);

  const matches = createMemo(() => findMatches(props.runs(), query()));
  const active = createMemo<ThreadMatch | null>(() => {
    const list = matches();
    if (list.length === 0) return null;
    const at = ((index() % list.length) + list.length) % list.length;
    return list[at] ?? null;
  });

  onMount(() => {
    input.focus();
    input.select();
  });

  onCleanup(() => {
    paintHighlights(null, "", null);
    const root = props.scroller();
    if (root) {
      for (const el of root.querySelectorAll("[data-find-current]")) {
        el.removeAttribute("data-find-current");
      }
    }
  });

  createEffect(() => {
    // Reset to first match when query changes.
    query();
    setIndex(0);
  });

  createEffect(() => {
    const hit = active();
    const q = query();
    const root = props.scroller();
    if (hit) props.onJump(hit.runId, hit.runIndex);
    requestAnimationFrame(() => {
      if (!root) return;
      for (const el of root.querySelectorAll("[data-find-current]")) {
        el.removeAttribute("data-find-current");
      }
      if (hit) {
        const target = root.querySelector<HTMLElement>(`.cv-run[data-run-id="${hit.runId}"]`);
        target?.setAttribute("data-find-current", "");
      }
      paintHighlights(root, q, hit);
    });
  });

  const step = (delta: number) => {
    const n = matches().length;
    if (n === 0) return;
    setIndex((i) => (((i + delta) % n) + n) % n);
  };

  const countLabel = () => {
    if (!query().trim()) return "";
    const n = matches().length;
    if (n === 0) return "No matches";
    const pos = (((index() % n) + n) % n) + 1;
    return `${pos} of ${n}`;
  };

  return (
    <search class="wk-find" aria-label="Find in conversation">
      <input
        ref={input}
        type="search"
        class="wk-find-input"
        aria-label="Find in conversation"
        placeholder="Find in conversation"
        value={query()}
        onInput={(e) => setQuery(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            props.onClose();
          } else if (e.key === "Enter") {
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
          }
        }}
      />
      <Show when={countLabel()}>
        <span class="wk-find-count" role="status">
          {countLabel()}
        </span>
      </Show>
      <IconButton
        icon="up"
        size={14}
        label="Previous match"
        disabled={matches().length === 0}
        onClick={() => step(-1)}
      />
      <IconButton
        icon="down"
        size={14}
        label="Next match"
        disabled={matches().length === 0}
        onClick={() => step(1)}
      />
      <IconButton icon="close" size={14} label="Close find" onClick={props.onClose} />
    </search>
  );
}
