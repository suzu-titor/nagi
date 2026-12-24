import { createSignal } from "solid-js";

/** Goes up whenever Nagi itself changes project files. */
export const [reviewTick, setReviewTick] = createSignal(0);
export const projectChanged = () => setReviewTick((n) => n + 1);
