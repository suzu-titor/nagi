/**
 * MOCK CONVERSATIONS. Replies are written here, by hand, and played back.
 * Development only. Nothing here runs an assistant.
 */
import { emit } from "@tauri-apps/api/event";
import type { ProjectLook, ThreadMark } from "../lib/commands/threads";
import type {
  AgentEvent,
  AgentItem,
  AgentRun,
  Origin,
  Tab,
  Thread,
  ThreadContent,
  ThreadDraft,
  ThreadSummary,
} from "../lib/contracts";
import { PLAN, REPORT } from "./mock-handoffs";
import { asContext, capture } from "./mock-pages";
import { type Handlers, HOUR, id, missing, now, start } from "./mock-tools";

export const DIFF = `diff --git a/src/tide.ts b/src/tide.ts
index 3f1c2aa..9b02d11 100644
--- a/src/tide.ts
+++ b/src/tide.ts
@@ -16,7 +16,7 @@ export function turningPoints(station: Station, from: number, to: number) {
   const points: { time: number; height: number }[] = [];
   let before = heightAt(station, from - MINUTE);
   let here = heightAt(station, from);
-  for (let time = from; time < to; time += MINUTE) {
+  for (let time = from; time <= to; time += MINUTE) {
     const next = heightAt(station, time + MINUTE);
     if ((here - before) * (next - here) < 0) points.push({ time, height: here });
     before = here;
diff --git a/test/tide.test.ts b/test/tide.test.ts
new file mode 100644
index 0000000..4c1a7de
--- /dev/null
+++ b/test/tide.test.ts
@@ -0,0 +1,5 @@
+import { turningPoints } from "../src/tide";
+
+test("finds a high water at midnight", () => {
+  expect(turningPoints(midnightStation, DAY, DAY * 2)[0]?.time).toBe(DAY * 2);
+});
`;

const emptyDraft = (): ThreadDraft => ({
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
});

const text = (t: string): AgentItem => ({ kind: "text", text: t });
const tool = (name: string, detail: string): AgentItem => ({ kind: "tool", name, detail });

/** `reading` is the tab that the made-up article is open in. */
export function threadHandlers(workspaces: string[], reading: Tab | undefined): Handlers {
  const [tide, lantern, recorder, weights] = workspaces;
  type Marks = Pick<ThreadSummary, "pinned" | "settled" | "archived" | "unread" | "asks">;
  const threads: {
    thread: Thread;
    draft: ThreadDraft;
    runs: AgentRun[];
    marks: Marks;
    branch: string | null;
    copiedFrom: ThreadContent["copiedFrom"];
    broughtFrom: string | null;
  }[] = [];
  const looks: ProjectLook[] = workspaces.map((workspaceId, i) => ({
    ...{ workspaceId, branch: ["main", "dimmer", "main", null][i] ?? null },
    ...{ logo: null, folded: i > 3 },
  }));
  const prompts = new Map<string, string>();

  const add = (
    workspaceId: string,
    title: string,
    ago: number,
    parent: { threadId: string; runId: string | null } | null = null,
    origin: Origin | null = "build",
  ) => {
    const thread: Thread = {
      id: id("thread"),
      workspaceId,
      title,
      temporary: false,
      origin,
      parentThreadId: parent?.threadId ?? null,
      parentRunId: parent?.runId ?? null,
      createdAt: now - (ago + 1) * HOUR,
      updatedAt: now - ago * HOUR,
    };
    const entry = {
      ...{ thread, draft: emptyDraft(), runs: [] as AgentRun[], branch: null as string | null },
      broughtFrom: null as string | null,
      copiedFrom: null as ThreadContent["copiedFrom"],
      marks: { pinned: false, settled: false, archived: false, unread: false, asks: false },
    };
    threads.push(entry);
    return entry;
  };
  const run = (
    entry: (typeof threads)[number],
    patch: Partial<AgentRun> & Pick<AgentRun, "text">,
    prompt?: string,
  ): AgentRun => {
    const made: AgentRun = {
      id: id("run"),
      threadId: entry.thread.id,
      workspaceId: entry.thread.workspaceId,
      mode: "ask",
      provider: "claude",
      model: null,
      effort: null,
      context: [],
      earlier: [],
      target: null,
      state: "done",
      message: null,
      transcript: [],
      approvals: [],
      permission: null,
      seq: 0,
      review: "none",
      reported: true,
      acceptedPaths: [],
      queuedAt: entry.thread.updatedAt,
      startedAt: entry.thread.updatedAt,
      endedAt: entry.thread.updatedAt + 9_000,
      ...patch,
    };
    made.seq = made.transcript.length;
    prompts.set(made.id, prompt ?? made.text);
    entry.runs.push(made);
    return made;
  };

  if (tide && lantern && reading && start.get("threads") !== "none") {
    const main = add(tide, "How predictions work", 1);
    const read = capture("page", reading);
    run(main, {
      text: "Summarize this page",
      context: [asContext(read, "S1")],
      transcript: [
        text(
          "A tide is a sum of simple waves, each with its own pace, and every harbour gives them its own heights and delays [S1.p2].\n\n- Measure a harbour long enough to tell the waves apart, then add them up for any day [S1.p3]\n- About two dozen waves are enough for most ports [S1.p3]\n- Weather is not in the table, and a deep low can add half a metre [S1.p5]",
        ),
      ],
    });
    const lead = run(main, {
      mode: "build",
      text: "Find the high water that falls on midnight. Have a helper write the test and another review the result.",
      transcript: [
        text(
          "The loop stops one minute early, so a turn on the last minute is never seen. I'll fix the bound and hand over the test and the review.",
        ),
        tool("Read", "src/tide.ts"),
        tool("Edit", "src/tide.ts"),
        tool("Helper", "Write the midnight test"),
        tool("Helper", "Review the change"),
        text(
          "Changed the bound in `src/tide.ts` and added a test that fails without it. The review found nothing else.",
        ),
      ],
      review: "open",
    });
    const writer = add(tide, "Write the midnight test", 1, {
      threadId: main.thread.id,
      runId: lead.id,
    });
    const asks = start.get("asks") === "1";
    run(writer, {
      mode: "build",
      text: "Write a test for a high water at exactly midnight. Change only test files.",
      transcript: [
        tool("Read", "src/tide.ts"),
        tool("Write", "test/tide.test.ts"),
        ...(asks ? [] : [text("Added one test in test/tide.test.ts. It fails on the old bound.")]),
      ],
      ...(asks
        ? {
            state: "waiting" as const,
            endedAt: null,
            approvals: [
              {
                requestId: "ask-1",
                name: "Bash",
                detail: "pnpm test test/tide.test.ts",
                answer: null,
                askedAt: Date.now(),
                said: null,
              },
            ],
          }
        : { review: "merged" as const }),
    });
    const reviewer = add(tide, "Review the change", 1, {
      threadId: main.thread.id,
      runId: lead.id,
    });
    run(reviewer, {
      mode: "build",
      text: "Review the change to turningPoints. Do not edit anything.",
      transcript: [
        tool("Read", "src/tide.ts"),
        text("The new bound is right. `heightAt` is called once more per day, which is fine."),
      ],
    });
    run(add(tide, "Labels on the chart", 26, null, "browse"), {
      text: "Which label placement reads best on a narrow chart?",
      transcript: [text("Put the time above the peak and the height below it.")],
    });
    run(add(tide, "Station gaps", 70, null, "browse"), {
      text: "What should happen when a station has a gap?",
      state: "interrupted",
      message: "Nagi closed before this finished.",
      transcript: [text("Leave the gap visible")],
    });
    run(add(tide, "Why some harbours dry out", 5, null, "browse"), {
      text: "Why do some harbours dry out at low water?",
      transcript: [
        text("Their floor lies above the lowest tide, so the last of the water leaves."),
      ],
    });
    run(add(tide, "Where the sources disagree", 8, null, "research"), {
      text: "Where do these sources disagree about storm surges?",
      transcript: [text("They agree on the cause and differ on how much of it a table can hold.")],
    });
    run(add(tide, "First questions about tides", 400, null, null), {
      text: "What do I need to know before I start?",
      transcript: [text("How a harbour's constants are measured, and who publishes them.")],
    });
    run(add(lantern, "Dimmer curve", 31, null, "browse"), {
      text: "Why does linear dimming look wrong?",
      transcript: [text("Eyes answer to ratios, not to steps.")],
    });
    const more = (
      place: string | undefined,
      title: string,
      ago: number,
      patch: Partial<AgentRun>,
      marks: Partial<Marks> = {},
      branch: string | null = "main",
    ) => {
      if (!place) return;
      const entry = add(place, title, ago, null, patch.mode === "ask" ? "research" : "build");
      Object.assign(entry, { branch, marks: { ...entry.marks, ...marks } });
      run(entry, { mode: "build", text: title, transcript: [text("Done.")], ...patch });
    };
    const going = { state: "running", endedAt: null } as const;
    const wants = { ...going, state: "waiting" } as const;
    const asked = { name: "Bash", detail: "cargo bench", answer: null, askedAt: now, said: null };
    more(lantern, "Fade the lamps in at dusk", 0.1, { ...going, provider: "grok" }, {}, "dimmer");
    const approvals = [{ ...asked, requestId: "ask-2" }];
    more(lantern, "Measure the driver", 0.4, { ...wants, model: "opus", approvals }, {}, "dimmer");
    more(lantern, "Which lamps come first", 3, { model: "sonnet" }, { asks: true }, "dimmer");
    more(lantern, "Colour temperature table", 20, {}, { unread: true }, "dimmer");
    more(recorder, "Gapless files over 4 GB", 6, { model: "opus" }, { pinned: true });
    more(recorder, "Wind filter", 9, { state: "failed", message: "Claude Code stopped." });
    more(recorder, "Rename takes by location", 50, { model: "sonnet" });
    more(recorder, "Battery estimate", 52, { state: "cancelled", provider: "grok" });
    more(weights, "Product page copy", 90, { mode: "ask" }, {}, null);
    more(tide, "Harbour names in two languages", 120, {}, { settled: true });
    more(recorder, "Import from the old app", 300, {}, { settled: true });
    more(lantern, "First sketch", 900, {}, { archived: true });
  }

  const entryOf = (threadId: string) => threads.find((t) => t.thread.id === threadId) ?? missing();
  const runOf = (runId: string) =>
    threads.flatMap((t) => t.runs).find((r) => r.id === runId) ?? missing();
  const active = (r: AgentRun) =>
    r.state === "queued" || r.state === "running" || r.state === "waiting";
  /** A conversation's runs and its helpers'. */
  const family = (threadId: string) =>
    threads
      .filter((t) => t.thread.id === threadId || t.thread.parentThreadId === threadId)
      .flatMap((t) => t.runs);
  const openReview = (threadId: string) => family(threadId).some((r) => r.review === "open");
  const changed = (threadId: string) =>
    void emit("thread:changed", { workspaceId: entryOf(threadId).thread.workspaceId, threadId });

  /** Every event of a run has the next number. */
  const tell = (r: AgentRun, e: Record<string, unknown>) => {
    r.seq += 1;
    void emit("agent:event", {
      runId: r.id,
      threadId: r.threadId,
      at: Date.now(),
      seq: r.seq,
      ...e,
    } as unknown as AgentEvent);
  };

  /** Plays a written reply back a few words at a time. */
  const play = (r: AgentRun, reply: string, review: AgentRun["review"] = "none") => {
    const send = (e: Record<string, unknown>) => tell(r, e);
    const words = reply.split(/(?<= )/);
    const step = () => {
      if (!active(r)) return;
      const part = words.splice(0, 3).join("");
      if (part) {
        const last = r.transcript.at(-1);
        if (last?.kind === "text") last.text += part;
        else r.transcript.push(text(part));
        send({ kind: "text", text: part });
        setTimeout(step, 60);
        return;
      }
      Object.assign(r, { state: "done", review, endedAt: Date.now() });
      send({ kind: "state", state: "done", message: null, review });
    };
    setTimeout(() => {
      r.state = "running";
      send({ kind: "state", state: "running", message: null });
      step();
    }, 400);
  };
  const begin = (
    args: Pick<AgentRun, "threadId" | "provider" | "model" | "text" | "context" | "earlier"> & {
      prompt: string;
      effort?: string | null;
    },
    patch: Partial<AgentRun>,
  ) => {
    const entry = entryOf(args.threadId);
    if (entry.runs.some(active)) {
      throw { code: "invalid", message: "Wait for the current reply, or stop it first." };
    }
    if (entry.runs.length === 0) entry.thread.title = args.text.slice(0, 60);
    entry.thread.updatedAt = Date.now();
    const { threadId: _, prompt, effort = null, ...rest } = args;
    const fresh = {
      state: "queued",
      queuedAt: Date.now(),
      startedAt: null,
      endedAt: null,
    } as const;
    return run(entry, { ...rest, effort, ...patch, ...fresh }, prompt);
  };

  const summaries = (workspaceId: string | null): ThreadSummary[] =>
    threads
      .filter((t) => !t.thread.parentThreadId)
      .filter((t) => (workspaceId ? t.thread.workspaceId === workspaceId : !t.thread.temporary))
      .sort((a, b) => b.thread.updatedAt - a.thread.updatedAt)
      .map((t) => {
        const latest = t.runs.at(-1);
        return {
          ...{ ...t.thread, ...t.marks, state: latest?.state ?? null },
          reviewOpen: openReview(t.thread.id),
          needsAnswer: family(t.thread.id).some((r) => r.approvals.some((q) => !q.answer)),
          helpersActive: family(t.thread.id).filter((r) => r.threadId !== t.thread.id && active(r))
            .length,
          activeAt: Math.max(t.thread.updatedAt, latest?.endedAt ?? 0),
          mode: latest?.mode ?? null,
          provider: latest?.provider ?? null,
          model: latest?.model ?? null,
          branch: t.runs.some((r) => r.mode === "build") ? (t.branch ?? "main") : null,
          helpers: threads.filter((h) => h.thread.parentThreadId === t.thread.id).length,
        };
      });
  const change: Record<ThreadMark, Partial<Marks>> = {
    pin: { pinned: true, settled: false, archived: false },
    unpin: { pinned: false },
    settle: { settled: true, archived: false, pinned: false, unread: false },
    archive: { archived: true, pinned: false, unread: false },
    restore: { settled: false, archived: false },
    seen: { unread: false },
    unread: { unread: true },
  };
  const lookOf = (workspaceId: string) =>
    looks.find((l) => l.workspaceId === workspaceId) ?? missing();

  return {
    thread_list: ({ workspaceId }) => summaries(workspaceId),
    thread_find: ({ query }) => {
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      return threads
        .filter((t) => {
          const said = JSON.stringify(t.runs.map((r) => [r.text, r.transcript])).toLowerCase();
          return words.length > 0 && words.every((word) => said.includes(word));
        })
        .map((t) => t.thread.id);
    },
    rail_load: () => ({ projects: looks, threads: summaries(null) }),
    thread_mark: ({ threadId, mark }) => {
      Object.assign(entryOf(threadId).marks, change[mark]);
      changed(threadId);
      return null;
    },
    project_fold: ({ workspaceId, folded }) => {
      lookOf(workspaceId).folded = folded;
      return null;
    },
    project_set_logo: ({ workspaceId, png }) => {
      lookOf(workspaceId).logo = png && `data:image/png;base64,${png}`;
      return null;
    },
    thread_create: ({ workspaceId, origin }) => {
      const made = add(workspaceId, "New conversation", 0, null, origin).thread;
      made.temporary = workspaceId === "browsing";
      return made;
    },
    thread_open: ({ threadId }): ThreadContent => ({
      ...entryOf(threadId),
      helpers: threads
        .filter((t) => t.thread.parentThreadId === threadId)
        .map(({ thread, runs }) => ({ thread, runs })),
    }),
    thread_rename: ({ threadId, title }) => Object.assign(entryOf(threadId).thread, { title }),
    thread_save_draft: ({ threadId, draft }) => {
      entryOf(threadId).draft = draft;
      return null;
    },
    thread_delete: ({ threadId }) => {
      threads.splice(threads.indexOf(entryOf(threadId)), 1);
      return null;
    },
    thread_set_origin: ({ threadId, origin }) => {
      changed(threadId);
      return Object.assign(entryOf(threadId).thread, { origin });
    },
    thread_copy: ({ threadId, origin, workspaceId }) => {
      const from = entryOf(threadId);
      const to = workspaceId ?? from.thread.workspaceId;
      const made = add(to, from.thread.title, 0, null, origin);
      made.runs.push(
        ...from.runs
          .filter((r) => !active(r))
          .map((r) => ({
            ...{ ...structuredClone(r), id: id("run"), threadId: made.thread.id, workspaceId: to },
            review: r.review === "none" ? ("none" as const) : ("elsewhere" as const),
          })),
      );
      const { id: source, title, workspaceId: place } = from.thread;
      made.thread.createdAt = Date.now();
      made.copiedFrom = { threadId: source, workspaceId: place, title };
      changed(made.thread.id);
      return made.thread;
    },
    thread_move: ({ threadId, workspaceId }) =>
      Object.assign(entryOf(threadId).thread, { workspaceId, temporary: false }),
    agent_providers: () => {
      const mode = start.get("providers");
      const mixed = mode === "mixed" || start.get("state") === "welcome";
      const none = mode === "none";
      return [
        {
          id: "claude",
          name: "Claude Code",
          available: !none,
          version: none ? null : "2.1.14",
          reason: none ? "Claude Code is not installed on this computer." : null,
          readingReason: none ? "Claude Code is not installed on this computer." : null,
          helpersReason: null,
          asksEdits: true,
          efforts: ["low", "medium", "high", "xhigh", "max"],
          models: [
            { id: "opus", name: "Opus 5.6", efforts: ["low", "medium", "high", "xhigh", "max"] },
            {
              id: "sonnet",
              name: "Sonnet 5.6",
              efforts: ["low", "medium", "high", "xhigh", "max"],
            },
            { id: "haiku", name: "Haiku 5.5", efforts: ["low", "medium", "high"] },
            { id: "claude-opus-5-5", name: "Opus 5.5", efforts: ["low", "medium", "high"] },
          ],
          ownModel: "Opus 5.6",
          state: none ? "setup_required" : "connected",
          account: none ? null : "alex@example.org, Claude Pro",
          installed: !none,
          installCommand: "irm https://claude.ai/install.ps1 | iex",
          loginCommand: "claude auth login",
          billingNote:
            "Uses your Claude subscription. If you configure an Anthropic API key in Claude Code, API usage is billed separately.",
        },
        {
          id: "codex",
          name: "Codex",
          available: !mixed && !none,
          version: none ? null : "0.180.0",
          reason: none
            ? "Codex is not installed on this computer."
            : mixed
              ? "Codex is installed, but not signed in yet."
              : null,
          readingReason: none || mixed ? "Codex is not ready." : null,
          helpersReason: "Only Claude Code can start helpers by itself for now.",
          asksEdits: false,
          efforts: [],
          models: [
            {
              ...{ id: "tide", name: "Tide", efforts: ["low", "medium", "high"] },
              fast: { note: "2x speed, increased usage", usual: false },
            },
          ],
          state: none ? "setup_required" : mixed ? "connect" : "connected",
          account: !mixed && !none ? "ChatGPT Plus" : null,
          installed: !none,
          installCommand: "npm install -g @openai/codex",
          loginCommand: "codex login",
          billingNote:
            "Uses your ChatGPT subscription. If you configure an OpenAI API key in Codex, API usage is billed separately.",
        },
        {
          id: "grok",
          name: "Grok",
          available: !mixed && !none,
          version: mixed || none ? null : "1.4.2",
          reason: mixed || none ? "Grok is not installed on this computer." : null,
          readingReason: mixed || none ? "Grok is not installed on this computer." : null,
          helpersReason: "Only Claude Code can start helpers by itself for now.",
          asksEdits: true,
          efforts: ["low", "medium", "high", "xhigh"],
          models: [{ id: "grok-4.5", name: "Grok 4.5", efforts: ["low", "medium", "high"] }],
          state: mixed || none ? "setup_required" : "connected",
          account: mixed || none ? null : "grok.com",
          installed: !(mixed || none),
          installCommand: "irm https://x.ai/cli/install.ps1 | iex",
          loginCommand: "grok login",
          billingNote:
            "Uses your SuperGrok subscription. If you configure an xAI API key in Grok, API usage is billed separately.",
        },
        {
          id: "gemini",
          name: "Gemini",
          available: !mixed && !none,
          version: none ? null : "0.9.3",
          reason: none
            ? "Gemini is not installed on this computer."
            : mixed
              ? "Gemini did not respond in time."
              : null,
          readingReason:
            "Gemini can't be asked with its tools off yet, so Nagi only uses it to build.",
          helpersReason: "Only Claude Code can start helpers by itself for now.",
          asksEdits: true,
          efforts: ["low", "medium", "high", "xhigh"],
          models: [
            {
              id: "gemini-4-neon",
              name: "Gemini Neon",
              efforts: ["low", "medium", "high", "xhigh"],
            },
          ],
          state: none ? "setup_required" : mixed ? "unavailable" : "connected",
          account: !mixed && !none ? "dev@example.org" : null,
          installed: !none,
          installCommand: "irm https://antigravity.google/cli/install.ps1 | iex",
          loginCommand: "agy auth login",
          billingNote:
            "Uses your Google account sign-in. If you configure a Gemini API key, API usage is billed separately.",
        },
        {
          id: "kimi",
          name: "Kimi Code",
          available: false,
          version: null,
          reason: "Kimi Code is not installed on this computer.",
          readingReason: "Kimi Code is not installed on this computer.",
          helpersReason: "Only Claude Code can start helpers by itself for now.",
          asksEdits: false,
          efforts: [],
          models: [],
          state: "setup_required",
          account: null,
          installed: false,
          installCommand: "irm https://code.kimi.com/kimi-code/install.ps1 | iex",
          loginCommand: "kimi login",
          billingNote: null,
        },
      ];
    },
    provider_setup_start: ({ provider, action }) => {
      const sessionId = id("setup");
      setTimeout(() => {
        void emit("provider-setup:data", {
          sessionId,
          data: `Running ${provider} ${action}...\r\n`,
        });
      }, 150);
      const end = { sessionId, code: 0, ok: true, closed: false, said: "" };
      setTimeout(() => {
        if (action === "install") void emit("provider-setup:exit", end);
        else void emit("provider-setup:page", { sessionId, shown: true, code: false });
      }, 800);
      return { sessionId, command: `${provider} ${action}` };
    },
    provider_setup_write: () => null,
    provider_setup_resize: () => null,
    provider_setup_cancel: () => null,
    provider_setup_page: () => null,
    run_rules: ({ mode, helpers }) => {
      if (mode === "ask") {
        return "Answer from the attached sources and cite them. You have no tools. (Mock text.)";
      }
      return helpers ? "You can hand tasks to as many helpers as the work needs. (Mock text.)" : "";
    },
    run_prompt: ({ runId }) => prompts.get(runId) ?? missing(),
    ask_start: ({ target, ...args }) => {
      const r = begin(args, { mode: "ask", target });
      const label = args.context.find((c) => c.kind === "page" || c.kind === "selection");
      const cite = label && "label" in label ? ` [${label.label}.p${label.blocks.length}]` : "";
      const asksWeb =
        args.prompt.includes("Nagi can look things up") && /\b(search|look)\b/i.test(args.text);
      const looking = asksWeb
        ? "Search: tide tables how accurate\nSearch: wave setup high water"
        : args.prompt.includes("only plan the searches")
          ? PLAN
          : args.prompt.includes("Nagi searched the web and read") &&
            REPORT.replace(/S1/g, label && "label" in label ? label.label : "S1");
      play(
        r,
        looking ||
          (target?.action === "brief"
            ? "**Goal**\nShow the right high water when it falls on midnight.\n\n**What should change**\nCheck the last minute of the day as well as the first.\n\n**Constraints**\nKeep the public functions as they are.\n\n**How to check it**\nA station whose tide turns at midnight lists that time."
            : `The table only adds up the waves, so the plan should say what it leaves out${cite}. A made-up station that turns at midnight is the case most likely to go wrong, so test that one first.\n\nEverything else in the plan still holds.`),
      );
      changed(args.threadId);
      return r.id;
    },
    agent_prompts: ({ kind, words }) => ({ kind, title: words.slice(0, 60), prompt: words }),
    agent_start: ({ continueRunId, helpers: _, helpersAtOnce: __, permission, ...args }) => {
      const r = begin(args, { mode: "build", permission: permission ?? "edits" });
      Object.assign(entryOf(args.threadId).marks, change.restore);
      if (continueRunId) runOf(continueRunId).review = "continued";
      r.transcript.push(tool("Read", "src/tide.ts"), tool("Edit", "src/tide.ts"));
      r.seq = 2;
      play(r, "Moved the bound so the last minute counts too, and added a test for it.", "open");
      changed(args.threadId);
      return r.id;
    },
    agent_delegate: ({ threadId, title, task, provider, model }) => {
      const entry = add(entryOf(threadId).thread.workspaceId, title, 0, { threadId, runId: null });
      const r = run(entry, { mode: "build", text: task, provider, model, state: "queued" });
      r.endedAt = null;
      play(r, "Looked through the change and found nothing to fix.");
      changed(threadId);
      return entry.thread;
    },
    agent_cancel: ({ runId }) => {
      const r = runOf(runId);
      Object.assign(r, { state: "cancelled", endedAt: Date.now() });
      tell(r, { kind: "state", state: "cancelled", message: null });
      return null;
    },
    agent_permission: ({ runId, permission }) => {
      const r = runOf(runId);
      r.permission = permission;
      tell(r, { kind: "permission", permission });
      if (permission !== "auto") return null;
      for (const asked of r.approvals.filter((q) => q.answer === null)) {
        asked.answer = "allowed";
        tell(r, { kind: "answered", requestId: asked.requestId, answer: "allowed", said: null });
      }
      play(r, "Ran the test. It passes, and it fails on the old bound.", "open");
      return null;
    },
    agent_questions: () =>
      threads.flatMap((t) =>
        t.runs.flatMap((r) =>
          r.approvals
            .filter((q) => q.answer === null)
            .map(({ requestId, name, detail, askedAt }) => {
              const lead = t.thread.parentThreadId ? entryOf(t.thread.parentThreadId) : t;
              return {
                ...{ requestId, name, detail, askedAt, runId: r.id },
                ...{ workspaceId: r.workspaceId, threadId: lead.thread.id },
                ...{ title: lead.thread.title, helper: lead === t ? null : t.thread.title },
              };
            }),
        ),
      ),
    agent_respond: ({ runId, requestId, allow, said }) => {
      const r = runOf(runId);
      const asked = r.approvals.find((q) => q.requestId === requestId) ?? missing();
      asked.answer = allow ? "allowed" : "refused";
      asked.said = said ?? null;
      tell(r, { kind: "answered", requestId, answer: asked.answer, said: asked.said });
      play(r, "Ran the test. It passes, and it fails on the old bound.", "open");
      return null;
    },
    agent_proposal: ({ runId }) => ({
      runId,
      diff: DIFF,
      files: [
        { path: "src/tide.ts", status: "M ", fit: "clean", alsoIn: [] },
        { path: "test/tide.test.ts", status: "A ", fit: "clean", alsoIn: [] },
      ],
    }),
    agent_accept: ({ runId, paths }) => {
      const r = Object.assign(runOf(runId), { review: "accepted", acceptedPaths: paths });
      changed(r.threadId);
      return null;
    },
    agent_reject: ({ runId }) => {
      const r = Object.assign(runOf(runId), { review: "rejected" });
      changed(r.threadId);
      return null;
    },
    run_set_outcome: ({ runId, outcome }) => {
      const target = runOf(runId).target;
      if (target) target.outcome = outcome;
      return null;
    },
    git_status: () => ({ repository: true, branch: "main", files: [] }),
    git_diff: () => "",
  };
}
