import { createSignal } from "solid-js";
import type { DiffSource } from "../../lib/commands/build";

/** Goes up whenever Nagi itself changes project files. */
export const [reviewTick, setReviewTick] = createSignal(0);
export const projectChanged = () => setReviewTick((n) => n + 1);

/** Set when a Build turn asks to open its diff in Changes. */
export const [wantedDiff, setWantedDiff] = createSignal<DiffSource | null>(null);
export const showRunDiff = (runId: string) => setWantedDiff({ kind: "run", runId });
