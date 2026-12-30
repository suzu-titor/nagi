/** Reads what a person types or pastes to name a tool server. */
import type { ToolServer } from "../../lib/commands/tools";

export interface Starts {
  command: string | null;
  url: string | null;
  args: string[];
}
export interface Pasted {
  name: string;
  line: string;
  values: { name: string; value: string }[];
  /** How many others stood next to it. */
  others: number;
}

/** A command line in words. Quotes hold a word together, and a backslash is part of a path. */
export function words(line: string): string[] {
  const found = line.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
  return found.map((w) => w.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b ?? ""));
}
const quoted = (word: string) => {
  if (word && !/[\s"']/.test(word)) return word;
  return word.includes('"') ? `'${word}'` : `"${word}"`;
};

export function read(line: string): Starts {
  const text = line.trim();
  if (/^https?:\/\//i.test(text)) return { command: null, url: text, args: [] };
  const [command = "", ...args] = words(text);
  return { command: command || null, url: null, args };
}
export const lineOf = (s: Pick<ToolServer, "command" | "url" | "args">): string =>
  s.url ?? [s.command ?? "", ...s.args].map(quoted).join(" ");

/** A short name for it, from what it is called where it comes from. */
export function nameFor(line: string): string {
  const { command, url, args } = read(line);
  let from = command?.split(/[/\\]/).at(-1) ?? "";
  if (url) {
    const host = URL.canParse(url) ? new URL(url).hostname : "";
    const parts = host.split(".").filter((p) => !["www", "mcp", "api"].includes(p));
    from = /^[\d.[\]:]+$/.test(host) ? "local" : (parts.at(-2) ?? parts[0] ?? "");
  } else if (/^(npx|uvx|bunx|pnpm|npm|node|python3?|docker|deno|cmd)(\.\w+)?$/i.test(from)) {
    const plain = args.filter((a) => !/^[-/]/.test(a) && !/^(dlx|run|exec|npx)$/.test(a));
    // A folder or a value may follow the package, so the first one names it.
    from = plain[0]?.split(/[/\\]/).at(-1) ?? from;
  }
  return from
    .replace(/@[^@]*$|\.(exe|cmd|[cm]?js|ts|py)$/gi, "")
    .replace(/^(mcp-)?server-|^mcp-|[-_]mcp([-_]server)?$|-server$/gi, "")
    .replace(/[^a-z0-9_-]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

/** Instructions leave a place for the key, which is no key. */
const PLACE = /^<.*>$|^\$?\{.*\}$|^\[.*\]$|\byour[-_ ]|^x{3,}$|^\.{3}$|_here$/i;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const starts = (v: unknown): v is Record<string, unknown> =>
  isRecord(v) && ["command", "url", "serverUrl", "httpUrl"].some((k) => typeof v[k] === "string");

function parsed(text: string): unknown {
  // Many instructions show only the inner piece, without the braces around it.
  for (const whole of [text, `{${text.replace(/,\s*$/, "")}}`]) {
    try {
      return JSON.parse(whole);
    } catch {
      // Then it is the other way, or no JSON.
    }
  }
  return null;
}

/** The piece of JSON that the instructions of nearly every tool server show. */
export function pasted(text: string): Pasted | null {
  if (!/^\s*["{]/.test(text)) return null;
  const said = parsed(text);
  if (!isRecord(said)) return null;
  const list = [said.mcpServers, said.servers, isRecord(said.mcp) && said.mcp.servers, said].find(
    (v) => isRecord(v) && Object.values(v).some(starts),
  );
  const all: [string, Record<string, unknown>][] = starts(said)
    ? [["", said]]
    : Object.entries((list || {}) as object).filter(([, v]) => starts(v));
  const [first] = all;
  if (!first) return null;
  const [name, one] = first;
  const url = [one.url, one.serverUrl, one.httpUrl].find((u) => typeof u === "string") as
    | string
    | undefined;
  const args = Array.isArray(one.args) ? one.args.map(String) : [];
  const line = lineOf({ command: url ? null : String(one.command), url: url ?? null, args });
  const held = url ? one.headers : one.env;
  return {
    name: name.replace(/[^a-z0-9_-]+/gi, "-").slice(0, 40) || nameFor(line),
    line,
    values: Object.entries(isRecord(held) ? held : {}).map(([name, value]) => ({
      name,
      value: PLACE.test(String(value).trim()) ? "" : String(value),
    })),
    others: all.length - 1,
  };
}
