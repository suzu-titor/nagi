/** What a block of code and a table can do in a reply: wrap, copy, and colours. */
import { showToast } from "../../ui";

const NAMES: Record<string, string> = {
  js: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  javascript: "JavaScript",
  ts: "TypeScript",
  mts: "TypeScript",
  typescript: "TypeScript",
  tsx: "TSX",
  jsx: "JSX",
  json: "JSON",
  jsonc: "JSON",
  css: "CSS",
  scss: "SCSS",
  html: "HTML",
  xml: "XML",
  py: "Python",
  python: "Python",
  rs: "Rust",
  rust: "Rust",
  go: "Go",
  java: "Java",
  md: "Markdown",
  markdown: "Markdown",
  sql: "SQL",
  yaml: "YAML",
  yml: "YAML",
  sh: "Shell",
  bash: "Shell",
  shell: "Shell",
  zsh: "Shell",
  console: "Shell",
  powershell: "PowerShell",
  ps1: "PowerShell",
  toml: "TOML",
  diff: "Diff",
  patch: "Diff",
  text: "Text",
  txt: "Text",
  plaintext: "Text",
};
export const languageName = (word: string) => NAMES[word.toLowerCase()] ?? word;

/** Longer blocks stay without colours, so that nothing waits for them. */
const MOST = 60_000;

let colors: typeof import("./code-colors") | undefined;

function color(root: HTMLElement): void {
  for (const code of root.querySelectorAll<HTMLElement>('.md-code code[class^="language-"]')) {
    const language = code.className.slice("language-".length).toLowerCase();
    if ((code.textContent?.length ?? 0) < MOST) colors?.paint(code, language);
  }
}

function button(act: string, label: string): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "md-act";
  el.dataset.act = act;
  el.title = label;
  el.setAttribute("aria-label", label);
  return el;
}

/** Which blocks don't wrap, by position, so that a text drawn again keeps them so. */
export const unwrapped = (root: HTMLElement): boolean[] =>
  [...root.querySelectorAll(".md-code")].map((el) => el.hasAttribute("data-long"));

function setLong(block: Element, long: boolean): void {
  block.toggleAttribute("data-long", long);
  const act = block.querySelector('[data-act="wrap"]');
  act?.setAttribute("aria-pressed", String(!long));
}

/** Runs after the text was drawn. The sanitizer lets no text bring buttons of its own. */
export function dress(root: HTMLElement, long: boolean[]): void {
  const blocks = root.querySelectorAll(".md-code");
  for (const [n, block] of blocks.entries()) {
    const acts = document.createElement("span");
    acts.className = "md-acts";
    acts.append(button("wrap", "Wrap long lines"), button("copy", "Copy code"));
    block.prepend(acts);
    setLong(block, long[n] ?? false);
  }
  for (const table of root.querySelectorAll(".md-table")) {
    const holder = document.createElement("div");
    holder.className = "md-sheet";
    table.replaceWith(holder);
    holder.append(table, button("copy", "Copy table"));
  }
  if (blocks.length === 0) return;
  if (colors) color(root);
  else {
    void import("./code-colors").then((loaded) => {
      colors = loaded;
      color(root);
    });
  }
}

const textOf = (holder: Element): string => {
  const rows = [...holder.querySelectorAll("tr")];
  if (rows.length === 0) return holder.querySelector("pre")?.textContent ?? "";
  // Tabs between cells, which is what a spreadsheet takes.
  return rows.map((r) => [...r.children].map((c) => c.textContent?.trim()).join("\t")).join("\n");
};

/** Whether the press was meant for one of these buttons. */
export function press(target: Element | null): boolean {
  const el = target?.closest<HTMLElement>(".md-act");
  const holder = el?.closest(".md-code, .md-sheet");
  if (!el || !holder) return false;
  if (el.dataset.act === "wrap") {
    setLong(holder, !holder.hasAttribute("data-long"));
    return true;
  }
  void navigator.clipboard.writeText(textOf(holder)).then(
    () => {
      el.dataset.done = "";
      setTimeout(() => delete el.dataset.done, 1_500);
    },
    () => showToast("Couldn't copy. Select the text and press Ctrl+C.", { error: true }),
  );
  return true;
}
