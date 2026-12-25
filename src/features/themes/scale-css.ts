/**
 * A build step, so that Text size and Corners reach every component. Font sizes and
 * corners written in pixels are multiplied by --text-scale and --corner-scale. Nobody
 * has to remember to use a token, and a new stylesheet is covered from its first line.
 *
 * Left alone: capsules (99px and over), circles, and anything inside calc() or var(),
 * which is arithmetic on a token that has been scaled already.
 */
const CORNERS = /^border(-(top|bottom|start|end)-(left|right|start|end))?-radius$/;

/** Runs `change` on each pixel length that is not inside brackets. */
function eachPx(value: string, change: (length: string, size: number, at: number) => string) {
  let depth = 0;
  let found = 0;
  return value.replace(/\(|\)|(?<![\w.#-])(\d*\.?\d+)px/g, (part, digits?: string) => {
    if (part === "(") depth += 1;
    else if (part === ")") depth -= 1;
    else if (depth === 0) return change(part, Number(digits), found++);
    return part;
  });
}

const times = (length: string, by: string) => `calc(${length} * var(--${by}, 1))`;

export function scaleValue(property: string, value: string): string {
  if (property === "font-size") {
    return eachPx(value, (length) => times(length, "text-scale"));
  }
  // In the shorthand the first length is the size. A line height after it stays.
  if (property === "font") {
    return eachPx(value, (length, _size, at) => (at === 0 ? times(length, "text-scale") : length));
  }
  if (CORNERS.test(property)) {
    return eachPx(value, (length, size) =>
      size > 0 && size < 99 ? times(length, "corner-scale") : length,
    );
  }
  return value;
}

/** The same, as a PostCSS plugin, which also sees stylesheets pulled in by @import. */
export const scaleSizes = () => ({
  postcssPlugin: "nagi-scale-sizes",
  Declaration(declaration: { prop: string; value: string; source?: { input: { file?: string } } }) {
    // Libraries keep their own sizes.
    if (declaration.source?.input.file?.includes("node_modules")) return;
    const scaled = scaleValue(declaration.prop, declaration.value);
    // Setting it again would make PostCSS visit it again.
    if (scaled !== declaration.value && !declaration.value.includes("-scale, 1)")) {
      declaration.value = scaled;
    }
  },
});
