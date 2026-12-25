/** What can be done with chosen sources. Nothing is sent before the person has seen it. */
import { unwrap } from "solid-js/store";
import type { Highlight, ResearchSource } from "../../lib/commands/research";
import type { ContextAttachment, PageBlock, PageCapture, PageSource } from "../../lib/contracts";
import {
  addCapture,
  fitCaptures,
  focusComposer,
  focusSend,
  nextSourceLabel,
  prepareBuild,
  prepareCaptures,
  setNotice,
  sourceId,
} from "../conversation";
import { startSummary } from "../notebook/asks";
import { passageToMarkdown } from "../notebook/keep-selection";
import { createPage, openPage } from "../notebook/pages";
import { showPanel } from "../shell/view";
import { listed, many, quoted } from "./collect";
import { attempt, current, highlights, inOrder, sourceOf, textOf } from "./state";

export const COMPARE =
  "Compare these sources: where they agree, where they differ, and what only one of them says";
const MAX_EXCERPT = 2_000;

/** The address a source is cited by. Files and notebook pages have one of Nagi's own. */
export const addressOf = (source: Pick<ResearchSource, "id" | "url">) =>
  source.url ?? `nagi:source/${source.id}`;

const names = (list: { title: string }[]) => listed(list.map((s) => quoted(s.title)));

const captureOf = (source: ResearchSource, blocks: PageBlock[]): PageCapture => ({
  id: source.id,
  tabId: "",
  scope: source.kind === "selection" ? "selection" : "page",
  source: { url: addressOf(source), title: source.title, capturedAt: source.capturedAt },
  blocks: structuredClone(unwrap(blocks)),
  characters: blocks.reduce((n, b) => n + b.text.length, 0),
  omitted: { ...unwrap(source.omitted) },
});

/** Shortens texts so that all of them have room, and says what does not go along. */
export function fitTexts(captures: PageCapture[], alone: boolean) {
  const { fitted, room } = fitCaptures(captures, alone);
  const short = fitted.filter((c, i) => c.blocks.length < (captures[i]?.blocks.length ?? 0));
  const left = captures.slice(fitted.length);
  const said = [
    short.length > 0 &&
      `Only the first part of ${names(short.map((c) => c.source))} goes along, because there is no room for more.`,
    left.length > 0 &&
      `A message can carry ${many(room, "more source")}, so ${names(left.map((c) => c.source))} ${left.length === 1 ? "is" : "are"} left out.`,
  ].filter((s) => s !== false);
  return { fitted, said: said.join(" ") };
}

/** The kept texts, shortened so that all of them have room, and what has to be said about it. */
export async function gather(sources: ResearchSource[], alone = false) {
  const empty = sources.filter((s) => !s.characters);
  const full = sources.filter((s) => s.characters);
  const captures = await Promise.all(full.map(async (s) => captureOf(s, await textOf(s.id))));
  const { fitted, said } = fitTexts(captures, alone);
  const none =
    empty.length > 0 &&
    `${names(empty)} ${empty.length === 1 ? "has" : "have"} no kept text, so ${empty.length === 1 ? "it is" : "they are"} not part of this.`;
  return { fitted, said: [none, said].filter(Boolean).join(" ") };
}

async function prepare(sources: ResearchSource[], request: string, least: number): Promise<void> {
  await attempt("The sources could not be read.", async () => {
    showPanel("agent");
    const { fitted, said } = await gather(sources);
    if (fitted.length < least) {
      const need =
        least > 1 ? "Comparing needs two sources with text." : "There is nothing to ask about.";
      return setNotice([need, said].filter(Boolean).join(" "));
    }
    if (!prepareCaptures(fitted, request)) return;
    if (said) setNotice(said);
    if (request) focusSend();
    else focusComposer();
  });
}

/** Puts the chosen sources into the message. The person asks and sends. */
export const askAcross = (sources: ResearchSource[]) => prepare(sources, "", 1);
export const compareWithAi = (sources: ResearchSource[]) => prepare(sources, COMPARE, 2);

/** A few words of a source, for a question about just those. */
export function askAboutWords(source: ResearchSource, text: string): void {
  showPanel("agent");
  const blocks: PageBlock[] = text
    .split("\n")
    .filter((t) => t.trim())
    .map((t, i) => ({ id: `p${i + 1}`, kind: "paragraph", level: null, text: t }));
  addCapture({
    ...captureOf(source, blocks),
    ...{ id: crypto.randomUUID(), scope: "selection" },
    omitted: { truncated: false, frames: 0, fields: 0 },
  });
  focusComposer();
}

export interface SummaryRequest {
  text: string;
  attachments: ContextAttachment[];
  /** What cannot be part of it, or an empty string. */
  aside: string;
}

/** Everything that a summary of these sources would send. Nothing is sent by this. */
export async function summaryRequest(sources: ResearchSource[]): Promise<SummaryRequest> {
  const { title = "", question = "" } = current() ?? {};
  const { fitted, said } = await gather(sources, true);
  const first = nextSourceLabel();
  const about = question.trim()
    ? `Use them to answer this question: ${question.trim()}`
    : `The research is called “${title}”.`;
  return {
    text: `Write a summary of these sources for my research page. ${about} Say where they agree and where they differ. Cite the passage behind every claim, and say what the sources leave open. Answer only with the summary.`,
    attachments: fitted.map((c, i) => ({
      ...{ kind: c.scope, id: c.id, title: c.source.title, label: `S${first + i}` },
      ...{ source: c.source, tabId: "", blocks: c.blocks, omitted: c.omitted },
    })),
    aside: said,
  };
}

/**
 * Sends it, for a new page of the research's notebook. The answer waits there as a proposal,
 * beside what could not be part of it.
 */
export async function citedSummary(request: SummaryRequest): Promise<boolean> {
  const done = await attempt("The summary could not be asked for.", async () => {
    const research = current();
    if (!research?.notebookId) return false;
    const { workspaceId, notebookId, title } = research;
    const page = await createPage({ workspaceId, notebookId, title: `Summary: ${title}` });
    openPage(notebookId, page.id);
    showPanel("notebook");
    startSummary(page, request.attachments, request.text, request.aside || null);
    return true;
  });
  return done === true;
}

/** A highlight as the source of a page. */
export function citationOf(highlight: Highlight): PageSource | null {
  const source = sourceOf(highlight.sourceId);
  if (!source) return null;
  return {
    id: sourceId(),
    url: addressOf(source),
    title: source.title,
    capturedAt: source.capturedAt,
    excerpt: [...highlight.text].slice(0, MAX_EXCERPT).join(""),
  };
}

/** Highlights as quotes with their notes, each with its citation. */
export function quotes(list: Highlight[]): { body: string; sources: PageSource[] } {
  const cited = list.flatMap((h) => {
    const source = citationOf(h);
    return source ? [{ h, source }] : [];
  });
  const body = cited
    .map(({ h, source }) => {
      const quote = `${passageToMarkdown(h.text)}[^${source.id}]`;
      return h.note.trim() ? `${quote}\n\n${h.note.trim()}` : quote;
    })
    .join("\n\n");
  return { body, sources: cited.map((c) => c.source) };
}

/** Puts a brief into Build as a draft: the question, what was marked, and the sources. */
export function turnIntoTask(chosen: ResearchSource[]): boolean {
  const research = current();
  if (!research) return false;
  const marked = chosen.flatMap((s) => inOrder(highlights.filter((h) => h.sourceId === s.id)));
  const found = quotes(marked);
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
  prepareBuild([
    {
      ...{ kind: "note", id: `research:${research.id}`, title: `Brief: ${research.title}` },
      content: parts.filter(Boolean).join("\n\n"),
      sources: [...found.sources, ...cited],
    },
  ]);
  return true;
}
