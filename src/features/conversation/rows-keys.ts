/** Arrow keys through what can be pressed in a sheet, from its search field on. */
export function rowKeys(e: KeyboardEvent & { currentTarget: HTMLElement }): void {
  if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
  const way = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (!way) return;
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-row]:not(:disabled)")];
  if (!rows.length) return;
  e.preventDefault();
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const search = e.currentTarget.querySelector<HTMLElement>("input");
  // Above the first row is the search field again.
  if (at === 0 && way < 0 && search) {
    search.focus();
    return;
  }
  rows[at < 0 ? (way > 0 ? 0 : rows.length - 1) : (at + way + rows.length) % rows.length]?.focus();
}
