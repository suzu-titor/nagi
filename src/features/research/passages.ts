/** Places in a kept text: from a selection, from words, and back to what is drawn. */
import type { Highlight, Place } from "../../lib/commands/research";
import type { PageBlock } from "../../lib/contracts";

/** The words of a place, with a line break between blocks. */
export function wordsAt(blocks: readonly PageBlock[], place: Place): string {
  const from = blocks.findIndex((b) => b.id === place.blockId);
  const to = blocks.findIndex((b) => b.id === place.endBlockId);
  if (from < 0 || to < from) return "";
  return blocks
    .slice(from, to + 1)
    .map((b, i) =>
      b.text.slice(i === 0 ? place.start : 0, from + i === to ? place.end : b.text.length),
    )
    .join("\n");
}

/** Where words are in a text. They may go on over several blocks. */
export function findWords(blocks: readonly PageBlock[], words: string): Place | null {
  const wanted = words.trim();
  if (!wanted) return null;
  const at = blocks
    .map((b) => b.text)
    .join("\n")
    .indexOf(wanted);
  if (at < 0) return null;
  const locate = (offset: number, end: boolean) => {
    let start = 0;
    for (const { id, text } of blocks) {
      const inside = offset - start;
      if (end ? inside <= text.length : inside < text.length) return { id, inside };
      start += text.length + 1;
    }
    return null;
  };
  const from = locate(at, false);
  const to = locate(at + wanted.length, true);
  if (!from || !to) return null;
  return { blockId: from.id, start: from.inside, endBlockId: to.id, end: to.inside };
}

export const wholeBlock = ({ id, text }: PageBlock): Place => ({
  ...{ blockId: id, start: 0, endBlockId: id, end: text.length },
});

/** Each block is one element that holds exactly its text, so offsets can be counted in it. */
const blocksIn = (root: Element) => [...root.querySelectorAll<HTMLElement>("[data-block]")];

function offsetIn(block: HTMLElement, node: Node, offset: number): number {
  const before = document.createRange();
  before.selectNodeContents(block);
  before.setEnd(node, offset);
  return before.toString().length;
}

/** The place of a selection inside `root`. Null when nothing of the text is selected. */
export function placeOf(range: Range, root: Element): Place | null {
  if (range.collapsed) return null;
  const touched = blocksIn(root).filter((b) => range.intersectsNode(b));
  let ends = touched.flatMap((block) => {
    const text = block.textContent ?? "";
    let start = block.contains(range.startContainer)
      ? offsetIn(block, range.startContainer, range.startOffset)
      : 0;
    let end = block.contains(range.endContainer)
      ? offsetIn(block, range.endContainer, range.endOffset)
      : text.length;
    const part = text.slice(start, end);
    // The space around a passage is not part of it.
    start += part.length - part.trimStart().length;
    end -= part.length - part.trimEnd().length;
    return end > start ? [{ id: block.dataset.block ?? "", start, end }] : [];
  });
  ends = ends.filter((e) => e.id);
  const [first] = ends;
  const last = ends.at(-1);
  if (!first || !last) return null;
  return { blockId: first.id, start: first.start, endBlockId: last.id, end: last.end };
}

export interface Segment {
  text: string;
  highlight: Highlight | null;
  /** Words that something else points to, marked for as long as they are the reason to be here. */
  shown: boolean;
  /** The first piece of a highlight takes the keyboard and says what it is. */
  first: boolean;
}

/** Cuts a block where highlights begin and end. Of two in one place, the newer is seen. */
export function segments(
  blocks: readonly PageBlock[],
  index: number,
  highlights: readonly Highlight[],
  shown: Place | null = null,
): Segment[] {
  const block = blocks[index];
  if (!block) return [];
  const order = new Map(blocks.map((b, i) => [b.id, i]));
  const part = (place: Place): [number, number] | null => {
    const from = order.get(place.blockId) ?? -1;
    const to = order.get(place.endBlockId) ?? -1;
    if (from < 0 || index < from || index > to) return null;
    const start = index === from ? place.start : 0;
    const end = index === to ? place.end : block.text.length;
    return end > start ? [start, Math.min(end, block.text.length)] : null;
  };
  const marks = highlights.flatMap((h) => {
    const span = h.place && part(h.place);
    return span ? [{ h, start: span[0], end: span[1] }] : [];
  });
  const lit = shown && part(shown);
  const cuts = [
    ...new Set([0, block.text.length, ...marks.flatMap((m) => [m.start, m.end]), ...(lit ?? [])]),
  ].sort((a, b) => a - b);
  const begun = new Set<string>();
  return cuts.slice(1).map((end, i) => {
    const start = cuts[i] ?? 0;
    const highlight = marks.findLast((m) => m.start <= start && m.end >= end)?.h ?? null;
    const first = !!highlight && highlight.place?.blockId === block.id && !begun.has(highlight.id);
    if (highlight) begun.add(highlight.id);
    return {
      ...{ text: block.text.slice(start, end), highlight, first },
      shown: !!lit && lit[0] <= start && lit[1] >= end,
    };
  });
}
