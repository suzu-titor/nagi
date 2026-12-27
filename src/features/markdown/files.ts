/** File names in a text, such as `src/tide.ts:42`. */

const KNOWN =
  /\.(?:[cm]?[jt]sx?|json5?|jsonc|mdx?|s?css|less|html?|vue|svelte|astro|py|rs|go|java|kts?|swift|cs|cpp|hpp|h|rb|php|lua|sh|bash|ps1|bat|cmd|sql|toml|ya?ml|ini|cfg|conf|env|lock|txt|csv|xml|svg|png|jpe?g|webp|gif|pdf|proto|graphql|prisma|gradle|tf)$/i;
const NAMED = /^(?:Dockerfile|Makefile|LICENSE|\.[a-z][\w.-]+)$/;

export interface NamedFile {
  path: string;
  line: number | null;
}

/** What a piece of code or a link names, or null when it is not a file. */
export function fileIn(text: string): NamedFile | null {
  const [, path = "", line] =
    /^(.+?)(?::(\d+)(?::\d+|-\d+)?|#L(\d+)(?:-L?\d+)?)?$/.exec(text)?.slice(0) ?? [];
  const at = line ?? /#L(\d+)/.exec(text)?.[1];
  // Drives have a colon. Anywhere else it belongs to an address or to code.
  if (!/^(?:[A-Za-z]:[\\/])?[\w@.\\/()[\]$+~-]+$/.test(path) || /^\/\/|[\\/]$/.test(path))
    return null;
  const name = path.split(/[\\/]/).at(-1) ?? "";
  const deep = name !== path;
  const file = KNOWN.test(name) || (deep && (NAMED.test(name) || /\w\.[a-z]\w{0,7}$/i.test(name)));
  // "obj.method()" is code, "app/(home)/page.tsx" is a file.
  if (!file || (!deep && /[()[\]$~]/.test(name))) return null;
  return { path, line: at ? Number(at) : null };
}
