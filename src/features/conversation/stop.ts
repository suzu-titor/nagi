import { AppError, call } from "../../lib/ipc";
import { showToast } from "../../ui";

/** Stops an answer that is being written, and says so when that did not work. */
export const stopRun = (runId: string): void =>
  void call("agent_cancel", { runId }).catch((e) =>
    showToast(e instanceof AppError ? e.message : "Couldn't stop it. Try again.", { error: true }),
  );
