/**
 * Work that a conversation handed on, and the pages a research looks up by itself.
 * Command name -> [arguments, result], as in `../contracts.ts`, which includes these.
 */
import type { AgentProvider, ContextAttachment, PageCapture } from "../contracts";

export type HandoffKind = "research" | "build";
export type HandoffState = "working" | "done" | "failed" | "stopped";

export interface FoundPage {
  url: string;
  title: string;
  state: "waiting" | "reading" | "kept" | "failed";
  /** Why there is no text of it, to follow its name. */
  why: string | null;
  sourceId: string | null;
}
/** How far it got. Saved as it is, so a research can go on after a restart. */
export interface HandoffDetail {
  title: string;
  /** Local only, before anything has started. */
  writing?: boolean;
  /** The words in Browse, before a brief was written. */
  original?: string;
  briefTitle?: string;
  /** What is happening, or where to go on from. A build only has "work". */
  step: "plan" | "search" | "read" | "write" | "work";
  /** The message that is being answered, or was answered last. */
  runId: string | null;
  who: { provider: AgentProvider["id"]; model: string | null; effort: string | null };
  searches: { words: string; found: number | null }[];
  /** Whose results they are. */
  engine: string | null;
  pages: FoundPage[];
  /** What a build waits for: an answer to an agent's question, or a look at its changes. */
  needs: "answer" | "review" | null;
  /** The page of the notebook that the report is on. */
  noteId: string | null;
  /** Why it stopped, or what it had to do without. */
  problem: string | null;
  /** What a research goes on to once it is written: a build with what was found. */
  next?: NextBuild | null;
  /** The conversation in the Build service, for a build that works there. */
  serviceId?: string | null;
  /** When the last of the work stopped. Missing while it goes on, and after Nagi was closed. */
  endedAt?: number | null;
  /** The page the person's words were about, when there was one beside the conversation. */
  about?: { title: string; url: string } | null;
}
export interface NextBuild {
  title?: string;
  original?: string;
  /** What to build, as the person said it. */
  text: string;
  workspaceId: string;
  who: HandoffDetail["who"];
  helpers: boolean;
  /** What else goes along: what was said, and the person's notes. */
  items: ContextAttachment[];
  /** The build, once it was started. */
  startedId: string | null;
}
export interface Handoff {
  id: string;
  kind: HandoffKind;
  /** The conversation it was asked for in. Null for one begun in Research itself. */
  fromThreadId: string | null;
  workspaceId: string;
  /** Null for a build of the Build service, whose conversation is `detail.serviceId`. */
  threadId: string | null;
  researchId: string | null;
  /** What the person wrote. */
  text: string;
  state: HandoffState;
  detail: HandoffDetail;
  createdAt: number;
}

export interface HandoffCommands {
  handoff_save: [{ item: Handoff }, null];
  /** Oldest first. */
  handoff_list: [undefined, Handoff[]];
  /** Tells an agent that asked for a research that it is under way, or why it is not. */
  research_asked: [{ id: string; handoffId: string | null; problem: string | null }, null];
  /** Asks a search engine, whose address already has the words in it, without any sign-in. */
  lookup_search: [{ address: string }, { url: string; title: string }[]];
  /** Reads one page of the web in a view of its own, without any sign-in. */
  lookup_read: [{ address: string; engine: string }, PageCapture];
}
