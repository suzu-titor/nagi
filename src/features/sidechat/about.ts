/** What a side chat is told of the conversation it stands beside, and quotes from replies. */
import type { ContextAttachment, ThreadContent } from "../../lib/contracts";
import { talkItem } from "../conversation/mentions";
import { isStep, stepLine } from "../conversation/rows";
import { isActive, replyText } from "../conversation/turn";

/** At most this much goes along: the end, where it got to. */
const MOST = 24_000;
const MOST_STEPS = 40;
const MOST_QUOTE = 4_000;

/** The conversation as it is now, also what a build that is still at work has done so far. */
export function mainAsItIs({ thread, runs }: ThreadContent): ContextAttachment {
  const said = runs.map((r) => {
    const steps = r.transcript.filter(isStep).map((s) => {
      const { verb, detail } = stepLine(s);
      return `- ${verb} ${detail}`.trim();
    });
    return [
      `Request:\n${r.text.trim()}`,
      steps.length && `What was done:\n${steps.slice(-MOST_STEPS).join("\n")}`,
      `Reply:\n${replyText(r) || "(none)"}`,
      isActive(r.state) && "This request is still being worked on.",
    ]
      .filter(Boolean)
      .join("\n\n");
  });
  const all = said.join("\n\n");
  const content = all.length > MOST ? `[…]\n${all.slice(-MOST)}` : all;
  return { ...(talkItem(thread, []) as Extract<ContextAttachment, { kind: "note" }>), content };
}

/** A passage to write about, in front of what is written next. */
export function quote(before: string, passage: string): string {
  const cut = passage.trim().replace(/\n{3,}/g, "\n\n");
  const words = cut.length > MOST_QUOTE ? `${cut.slice(0, MOST_QUOTE)}…` : cut;
  const marked = words
    .split("\n")
    .map((line) => `> ${line}`.trimEnd())
    .join("\n");
  return `${before.trim() ? `${before.trimEnd()}\n\n` : ""}${marked}\n\n`;
}
