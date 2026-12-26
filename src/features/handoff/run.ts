/** Waits for a reply in a conversation that may not be on screen. */
import type { AgentRun } from "../../lib/contracts";
import { AppError, call, on } from "../../lib/ipc";
import { isActive } from "../conversation/turn";

/** An event can be missed while the window is busy, so it also looks by itself. */
const LOOK = 5_000;

export async function ended(
  place: { workspaceId: string; threadId: string },
  runId: string,
  /** Told about every change on the way. */
  onState: (state: AgentRun["state"]) => void = () => {},
): Promise<AgentRun> {
  let wake = () => {};
  const stop = await on("agent:event", (e) => {
    if (e.runId !== runId || e.kind !== "state") return;
    onState(e.state);
    if (!isActive(e.state)) wake();
  });
  try {
    for (;;) {
      const woken = new Promise<void>((done) => {
        wake = done;
        setTimeout(done, LOOK);
      });
      const { runs } = await call("thread_open", place);
      const run = runs.find((r) => r.id === runId);
      if (!run) throw new AppError("not_found", "The conversation was deleted.");
      onState(run.state);
      if (!isActive(run.state)) return run;
      await woken;
    }
  } finally {
    stop();
  }
}
