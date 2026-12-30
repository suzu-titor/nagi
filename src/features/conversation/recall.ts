/** Earlier messages, brought back with the arrow keys in an empty box. */
export interface Recalled {
  at: number;
  /** As it came back. Once it is changed, it is a message like any other. */
  text: string;
}

/**
 * One step back or forward. Null when the arrow key has its usual meaning. Past the newest
 * message the box is empty again.
 */
export function step(
  earlier: readonly string[],
  now: Recalled | null,
  text: string,
  way: "back" | "forward",
): Recalled | null {
  const list = earlier.filter((said, i) => said.trim() && said !== earlier[i + 1]);
  const walking = now && now.text === text && text !== "" ? now.at : null;
  if (walking === null && (text !== "" || way === "forward")) return null;
  const at = (walking ?? list.length) + (way === "back" ? -1 : 1);
  if (at < 0) return null;
  return { at, text: list[at] ?? "" };
}
