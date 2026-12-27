/** Gives the message that has just begun a build to the other models as well. */
import { unwrap } from "solid-js/store";
import type { AgentRun, ThreadDraft } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { showToast } from "../../ui";
import { inWords } from "../conversation/message";
import { emptyDraft, modelName, providers, refreshList, setNotice } from "../conversation/state";
import { buildPrompt, nextTurn } from "../conversation/turn";
import type { Who } from "./pick";

export const nameOf = (who: Pick<Who, "provider" | "model">): string =>
  modelName(who.provider, who.model) ??
  providers()?.find((p) => p.id === who.provider)?.name ??
  who.provider;

export type Terms = Pick<ThreadDraft, "helpers" | "helpersAtOnce" | "permission">;

export async function startOthers(first: AgentRun, whom: Who[], terms: Terms): Promise<void> {
  const { text } = first;
  const context = structuredClone(unwrap(first.context));
  const message = nextTurn([], {
    ...{ ...emptyDraft(), mode: "build", withReading: true, attachments: context, text },
  });
  let made: { id: string }[];
  try {
    const all = await call("job_begin", { threadId: first.threadId, more: whom.length });
    made = all.filter((t) => t.id !== first.threadId);
  } catch (e) {
    setNotice(`Only ${nameOf(first)} got this message. ${inWords(e)}`);
    return;
  }
  await Promise.all(
    whom.map(async (who, i) => {
      const id = made[i]?.id;
      if (!id) return;
      const helpers =
        terms.helpers && providers()?.find((p) => p.id === who.provider)?.helpersReason === null;
      // What is written there next goes on building, with the same model.
      const draft = { ...emptyDraft(), ...terms, ...who, mode: "build" as const };
      try {
        await call("agent_start", {
          ...{ threadId: id, ...who, text, prompt: message.prompt, context },
          ...{ current: buildPrompt(text, context), earlier: [], continueRunId: null, helpers },
          ...{ helpersAtOnce: helpers ? terms.helpersAtOnce : null, permission: terms.permission },
        });
        await call("thread_save_draft", { threadId: id, draft }).catch(() => {});
      } catch (e) {
        const kept = { ...draft, text, attachments: context };
        await call("thread_save_draft", { threadId: id, draft: kept }).catch(() => {});
        showToast(`${nameOf(who)} could not begin. ${inWords(e)}`, { error: true });
      }
    }),
  );
  await refreshList().catch(() => {});
}
