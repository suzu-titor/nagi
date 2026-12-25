/**
 * Searching Settings reads the rows that are there: each carries its name and other
 * words in `data-setting`, shows its name and note in `.st-name`, and sits under its
 * group's heading inside its category. A section needs nothing else to be found.
 */

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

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
    const hit = words.length > 0 && words.every((word) => text.includes(word));
    row.toggleAttribute("data-hit", hit);
    if (hit) hits.push(row);
  }
  return hits;
}
