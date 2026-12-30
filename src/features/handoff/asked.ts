/** Researches that an agent asks for while it builds. They run like any other, and are seen. */
import { AppError, call, on } from "../../lib/ipc";
import { isMain } from "../../lib/windows";
import {
  chosenEffort,
  chosenModel,
  chosenProvider,
  emptyDraft,
  loadProviders,
  whyNot,
} from "../conversation/state";
import { aimOf } from "../research/aim";

async function begin(workspaceId: string, question: string): Promise<string> {
  await loadProviders();
  // Whoever answers in Research as a rule, not the one that builds.
  const draft = emptyDraft();
  const using = chosenProvider(draft);
  if (!using) throw new AppError("unavailable", "Nobody is connected who could do the research.");
  const why = whyNot(using, "ask");
  if (why) throw new AppError("unavailable", why);
  const { startInquiry } = await import("./inquiry");
  return startInquiry({
    ...{ from: null, workspaceId, text: question, topic: aimOf(question), items: [] },
    who: { provider: using.id, model: chosenModel(draft), effort: chosenEffort(draft) },
  });
}

export const followAsked = () =>
  on("research:asked", async ({ id, workspaceId, question }) => {
    // Every window hears it, and one does the work.
    if (!isMain()) return;
    let handoffId: string | null = null;
    let problem: string | null = null;
    try {
      handoffId = await begin(workspaceId, question);
    } catch (cause) {
      if (!(cause instanceof AppError)) console.error(cause);
      problem = cause instanceof AppError ? cause.message : "It could not be started.";
    }
    // Nobody may be waiting any more. The research goes on, and is there to be seen.
    await call("research_asked", { id, handoffId, problem }).catch(() => {});
  });
