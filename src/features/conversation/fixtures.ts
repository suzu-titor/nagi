/** Made-up runs and sources for tests. */
import type { AgentRun, ContextAttachment, ThreadDraft } from "../../lib/contracts";

export const page = (
  label: string,
  texts: string[],
  url = `https://${label.toLowerCase()}.example.com/`,
): Extract<ContextAttachment, { kind: "page" | "selection" }> => ({
  kind: "page",
  id: `capture-${label}`,
  title: `Page ${label}`,
  label,
  source: { url, title: `Page ${label}`, capturedAt: 1 },
  tabId: "t1",
  blocks: texts.map((text, i) => ({ id: `p${i + 1}`, kind: "paragraph", level: null, text })),
  omitted: { truncated: false, frames: 0, fields: 0 },
});

export const note = (id: string, content: string, title = "Kept"): ContextAttachment => ({
  kind: "note",
  id,
  title,
  content,
  sources: [{ id: "abc123", url: "https://example.com/a", title: "A", capturedAt: 1, excerpt: "" }],
});

export const run = (id: string, patch: Partial<AgentRun> = {}): AgentRun => ({
  id,
  threadId: "th1",
  workspaceId: "w1",
  mode: "ask",
  provider: "claude",
  model: null,
  effort: null,
  text: `Question ${id}`,
  context: [],
  earlier: [],
  target: null,
  state: "done",
  message: null,
  transcript: [{ kind: "text", text: `Reply ${id}` }],
  approvals: [],
  permission: null,
  seq: 0,
  review: "none",
  reported: false,
  acceptedPaths: [],
  queuedAt: 1,
  startedAt: 1,
  endedAt: 2,
  ...patch,
});

export const draft = (patch: Partial<ThreadDraft> = {}): ThreadDraft => ({
  text: "",
  attachments: [],
  mode: "ask",
  provider: null,
  model: null,
  effort: null,
  helpers: true,
  helpersAtOnce: null,
  permission: null,
  left: [],
  withReading: false,
  ...patch,
});
