/**
 * One sign-in, two names: in Browse and Research a person talks to Claude or ChatGPT, and in Build
 * the program of the same company does the work.
 */
import type { AgentProvider, RunMode } from "../../lib/contracts";

const TALKS: Partial<Record<AgentProvider["id"], string>> = {
  claude: "Claude",
  codex: "ChatGPT",
  kimi: "Kimi",
};

/** What it is called where a question is asked, or where something is built. */
export const calledIn = (p: AgentProvider, mode: RunMode): string =>
  mode === "ask" ? (TALKS[p.id] ?? p.name) : p.name;

/** What the account is called, which is the same for both. */
export const accountName = (p: AgentProvider): string => calledIn(p, "ask");

/** Its default, with the version that this is now, where it says so. */
export const itsDefault = (p: AgentProvider): string =>
  p.ownModel ? `Its default, now ${p.ownModel}` : "Its default model";

/** The same in a list where others stand beside it. */
export const defaultOf = (p: AgentProvider, mode: RunMode): string =>
  `${calledIn(p, mode)}, its default${p.ownModel ? ` (${p.ownModel})` : ""}`;
