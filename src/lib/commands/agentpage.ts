/** The page an assistant uses while it builds. Command name -> [arguments, result]. */
import type { Bounds } from "../contracts";

export interface AgentPage {
  threadId: string;
  url: string;
  title: string;
  loading: boolean;
  error: { code: string; message: string } | null;
  /** The person has it, and the assistant waits. */
  held: boolean;
  /** What the assistant is doing with it right now, such as "Clicking Save". */
  doing: string | null;
}

export type AgentPageAction =
  | { kind: "show"; bounds: Bounds }
  | { kind: "hide" | "snapshot" | "back" | "reload" | "take" | "giveBack" | "close" };

export interface AgentPageCommands {
  agent_page: [{ threadId: string; action: AgentPageAction }, string | null];
  agent_page_state: [{ threadId: string }, AgentPage | null];
}

export interface AgentPageEvents {
  "agentpage:changed": AgentPage;
  "agentpage:closed": { threadId: string };
}
