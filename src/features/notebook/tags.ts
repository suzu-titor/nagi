/** `#tag` at the start of a line or after a space. The native side reads them the same way. */
const TAG = /(^|[\s(])#([\p{L}\p{N}_/-]+)/gmu;

/** Every tag of a text, with where its # is. Code has to be left out by the caller. */
export function tagsIn(text: string): { at: number; name: string }[] {
  const found: { at: number; name: string }[] = [];
  for (const m of text.matchAll(TAG)) {
    const name = (m[2] as string).replace(/[/-]+$/, "");
    if (/\D/.test(name)) found.push({ at: (m.index ?? 0) + (m[1] as string).length, name });
  }
  return found;
}
