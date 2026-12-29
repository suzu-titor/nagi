import type { AgentProvider } from "../contracts";

/** One of a subscription's limits, as the provider's own program reports it. */
export interface UsageWindow {
  kind: "session" | "week" | "month" | "other";
  minutes: number | null;
  /** The models it counts for, when it is not all of them. */
  models: string | null;
  /** Percent. */
  used: number;
  resetsAt: number | null;
}

export interface UsageLimits {
  provider: AgentProvider["id"];
  plan: string | null;
  windows: UsageWindow[];
  /** Why there are none. */
  reason: string | null;
  readAt: number;
}

/** What Nagi's own messages used on one day, with one model, in one project. */
export interface UsageCount {
  /** As in "2026-12-27", in the time of this computer. */
  day: string;
  provider: AgentProvider["id"];
  model: string | null;
  workspaceId: string;
  messages: number;
  /** Tokens read anew and written. Those the provider still had in memory are `cached`. */
  input: number;
  output: number;
  cached: number;
  /** Messages whose assistant did not say what they used. */
  unknown: number;
  /** Milliseconds from start to end, waiting for the person included. */
  took: number;
}

export interface UsageCommands {
  /** For each installed assistant. Asks them anew when `again`, or when it is a while ago. */
  usage_limits: [{ again: boolean }, UsageLimits[]];
  usage_counts: [{ days: number }, UsageCount[]];
}
