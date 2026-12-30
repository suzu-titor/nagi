/**
 * Searching Settings reads the rows that are there: each carries its name and other
 * words in `data-setting`, shows its name and note in `.st-name`, and sits under its
 * group's heading inside its category. A section needs nothing else to be found.
 */

/** Whether the text has a word that begins like this. A number has to be the whole number. */
const has = (text: string, word: string) => {
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    const starts = !/[\p{L}\p{N}]/u.test(text[at - 1] ?? " ") || !/^[\p{L}\p{N}]/u.test(word);
    if (starts && !(/^\d+$/.test(word) && /\d/.test(text[at + word.length] ?? " "))) return true;
  }
  return false;
};

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Where to begin: "mode 1" also finds what is said of a model on 1 May, but means its own row. */
export function bestOf(hits: readonly HTMLElement[], query: string): number {
  const phrase = plain(query).trim().replace(/\s+/g, " ");
  const named = (row: HTMLElement) =>
    has(
      plain(row.querySelector(".st-name > :not(p)")?.textContent ?? row.textContent ?? ""),
      phrase,
    );
  return Math.max(0, hits.findIndex(named));
}

/** Marks every row that has all the words, with `data-hit`, and returns them in order. */
export function markMatches(root: HTMLElement, query: string): HTMLElement[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  const hits: HTMLElement[] = [];
  for (const row of root.querySelectorAll<HTMLElement>("[data-setting]")) {
    const text = plain(
      [
        row.dataset.setting,
        row.querySelector(".st-name")?.textContent ?? row.textContent,
        row.closest(".st-group")?.querySelector("h3")?.textContent,
        row.closest("[data-category]")?.getAttribute("aria-label"),
      ].join(" "),
    );
    const hit = words.length > 0 && words.every((word) => has(text, word));
    row.toggleAttribute("data-hit", hit);
    if (hit) hits.push(row);
  }
  return hits;
}
