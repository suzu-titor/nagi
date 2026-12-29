/**
 * What the chosen agent brings along for a message to Build: its skills, named with "$", and
 * its own commands, typed with "/". A question, and a build in Nagi's copy, have none.
 */
import { createEffect, createMemo } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { FoundTools } from "../../lib/commands/tools";
import { lookFor, toolsOf } from "../tools/state";
import type { Typing } from "./mentions";
import { placeNow } from "./place";
import type { SlashCommand } from "./slash";
import { chosenProvider, draft, patchDraft, runs } from "./state";

/** The skill the caret is naming, if any. An amount such as $20 is not one. */
export function skillAt(text: string, caret: number): Typing | null {
  const found = /(^|[\s([{"'])\$((?:[a-z][\w:.-]{0,99})?)$/i.exec(text.slice(0, caret));
  return found ? { start: found.index + (found[1]?.length ?? 0), query: found[2] ?? "" } : null;
}

/** Who could have any here, or null. */
function asked() {
  const here = workspace();
  const who = chosenProvider();
  const can = draft().mode === "build" && here?.trusted && placeNow().kind !== "copy";
  // The others do not tell their skills, and Nagi keeps their commands from starting.
  return can && who && (who.id === "claude" || who.id === "codex") ? { who, at: here.id } : null;
}
export const hasSkills = () => asked() !== null;
/** Finds them out while they are wanted. Just after a start the agent may be known only later. */
export function lookForSkills(typing: () => boolean): void {
  const wanted = createMemo(typing);
  createEffect(() => {
    const now = wanted() ? asked() : null;
    if (now) void lookFor(now.who.id, now.at);
  });
}
export function skillsNow(): FoundTools | undefined {
  const now = asked();
  return now ? toolsOf(now.who.id, now.at) : undefined;
}

/** What the message names, so that the box can show it as such. */
export function namedWords(text: string): string[] {
  const found = /[$/]/.test(text) ? skillsNow() : undefined;
  if (!found) return [];
  const first = /^\/(\S+)/.exec(text)?.[1];
  const known = [...found.commands, ...found.skills].some((c) => c.name === first);
  return [...found.skills.map((s) => `$${s.name}`), ...(first && known ? [`/${first}`] : [])];
}

/** The agent's own commands. It hears one only at the start of a message, so it goes there. */
export function ownCommands(typed: string): SlashCommand[] {
  const found = skillsNow();
  const who = chosenProvider()?.id;
  if (!found || who !== "claude") return [];
  const begun = runs().some((r) => r.mode === "build" && r.provider === who);
  const row = (name: string, note: string): SlashCommand => ({
    ...{ name, note },
    run: () => patchDraft({ text: `/${name} ${draft().text.trimStart()}` }),
  });
  return [
    // There is nothing to shorten before the first message.
    ...found.commands.filter((c) => begun || c.name !== "compact").map((c) => row(c.name, c.note)),
    // All of the skills would bury the rest, so they come with the first letter.
    ...(typed ? found.skills.map((s) => row(s.name, s.note)) : []),
  ];
}
