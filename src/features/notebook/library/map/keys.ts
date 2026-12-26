/** Where the keyboard goes in the list of pages behind the map. */

const PAGE = 10;
const PAUSE = 700;

/** Undefined for a key that does not move. */
export function step(key: string, at: number, total: number): number | undefined {
  const to: Record<string, number> = {
    ArrowDown: at + 1,
    ArrowRight: at + 1,
    ArrowUp: at - 1,
    ArrowLeft: at - 1,
    PageDown: at + PAGE,
    PageUp: at - PAGE,
    Home: 0,
    End: total - 1,
  };
  const next = to[key];
  return next === undefined ? undefined : Math.min(Math.max(next, 0), total - 1);
}

/** Typing goes to the next page whose name starts with the letters. */
export function createFinder(pause = PAUSE) {
  let typed = "";
  let last = 0;
  return (key: string, titles: readonly string[], at: number, now = performance.now()) => {
    if (now - last > pause) typed = "";
    if (key.length !== 1 || (key === " " && !typed)) return undefined;
    last = now;
    typed += key.toLowerCase();
    const same = [...typed].every((c) => c === typed[0]);
    const wanted = same ? (typed[0] as string) : typed;
    const from = same ? at + 1 : at;
    for (let n = 0; n < titles.length; n++) {
      const place = (from + n) % titles.length;
      if (titles[place]?.toLowerCase().startsWith(wanted)) return place;
    }
    return at;
  };
}
