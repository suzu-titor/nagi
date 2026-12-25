/**
 * Typing in a list jumps to the row that starts with what was typed. One letter typed
 * again and again walks through the rows that start with it.
 */
export function createTypeahead(label: (row: HTMLElement) => string, pause = 700) {
  let typed = "";
  let at = 0;
  /** True when the key was part of the search. */
  return (key: string, rows: HTMLElement[], current: number): boolean => {
    if (key.length !== 1) return false;
    const now = performance.now();
    if (now - at > pause) typed = "";
    // A space on its own presses the row, as it does on any button.
    if (key === " " && !typed) return false;
    at = now;
    typed += key.toLowerCase();
    const same = [...typed].every((c) => c === typed[0]);
    const wanted = same ? (typed[0] as string) : typed;
    // More letters refine the choice, so the row already chosen may keep it.
    const from = same ? current + 1 : Math.max(current, 0);
    const order = [...rows.slice(from), ...rows.slice(0, from)];
    order.find((row) => label(row).trim().toLowerCase().startsWith(wanted))?.focus();
    return true;
  };
}
