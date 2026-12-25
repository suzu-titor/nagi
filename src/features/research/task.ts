/** What a research has found, as something to build from. */
import type { Highlight, Research, ResearchSource } from "../../lib/commands/research";
import type { ContextAttachment, PageSource } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { sourceId } from "../conversation";
import { passageToMarkdown } from "../notebook/keep-selection";
import { inOrder } from "./state";

const MAX_EXCERPT = 2_000;

/** The address a source is cited by. Files and notebook pages have one of Nagi's own. */
export const addressOf = (source: Pick<ResearchSource, "id" | "url">) =>
  source.url ?? `nagi:source/${source.id}`;

/** A highlight as the source of a page. */
export const citing = (highlight: Highlight, source: ResearchSource): PageSource => ({
  id: sourceId(),
  url: addressOf(source),
  title: source.title,
  capturedAt: source.capturedAt,
  excerpt: [...highlight.text].slice(0, MAX_EXCERPT).join(""),
});

/** Highlights as quotes with their notes, each with its citation. */
export function quoting(cited: { h: Highlight; source: PageSource }[]) {
  const body = cited
    .map(({ h, source }) => {
      const quote = `${passageToMarkdown(h.text)}[^${source.id}]`;
      return h.note.trim() ? `${quote}\n\n${h.note.trim()}` : quote;
    })
    .join("\n\n");
  return { body, sources: cited.map((c) => c.source) };
}

/** The question, what was marked, and the sources, with their citations. */
export function briefOf(
  research: Pick<Research, "id" | "title" | "question">,
  chosen: ResearchSource[],
  highlights: readonly Highlight[],
): ContextAttachment {
  const found = quoting(
    chosen.flatMap((s) =>
      inOrder(highlights.filter((h) => h.sourceId === s.id)).map((h) => ({
        h,
        source: citing(h, s),
      })),
    ),
  );
  const cited = chosen.map(
    (s): PageSource => ({
      ...{ id: sourceId(), url: addressOf(s), title: s.title, capturedAt: s.capturedAt },
      excerpt: null,
    }),
  );
  const line = (s: ResearchSource, i: number) =>
    `- ${s.title}${s.path ? ` (${s.path} in this project)` : ""} [^${cited[i]?.id}]`;
  const parts = [
    `# ${research.title}`,
    research.question.trim(),
    found.body && `## What the research found\n\n${found.body}`,
    chosen.length > 0 && `## Sources\n\n${chosen.map(line).join("\n")}`,
  ];
  return {
    ...{ kind: "note", id: `research:${research.id}`, title: `Brief: ${research.title}` },
    content: parts.filter(Boolean).join("\n\n"),
    sources: [...found.sources, ...cited],
  };
}

/** The brief of the research that a conversation belongs to, or null when there is none. */
export async function briefFor(talk: {
  id: string;
  workspaceId: string;
}): Promise<ContextAttachment | null> {
  const { id, workspaceId } = talk;
  const research = (await call("research_list", { workspaceId })).find((r) => r.threadId === id);
  if (!research) return null;
  const within = { workspaceId, researchId: research.id };
  const [sources, highlights] = await Promise.all([
    call("research_source_list", within),
    call("research_highlight_list", within),
  ]);
  return briefOf(research, sources, highlights);
}
