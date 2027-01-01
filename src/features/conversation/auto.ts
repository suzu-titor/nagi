/**
 * Who answers in Browse when nobody was picked: the fastest model of the assistant and, once a
 * conversation gets harder, a smarter one of the same company that is still quick. Nothing is
 * asked of anyone to decide it. Nagi sends a conversation along with every message, so the
 * next model knows all that the one before it did.
 */
import type { AgentModel, AgentProvider } from "../../lib/contracts";

export interface Pick {
  /** Null is the provider's own, where its list names nothing better. */
  model: string | null;
  effort: string | null;
}

/** What companies call their small, quick models. */
const QUICK = /haiku|luna|mini|nano|spark|flash|lite|fast/i;
/** Named as the one between quick and large. Where there is none, the newest one is told to be brief. */
const BETWEEN = /sonnet/i;

/** "GPT-6.3-Astra" is newer than "GPT-6-Luna". A name without a number is the latest of its kind. */
function versionOf(m: AgentModel): number[] {
  const found = /\d+(?:[.-]\d+)*/.exec(m.name) ?? /\d+(?:[.-]\d+)*/.exec(m.id);
  return found ? found[0].split(/[.-]/).map(Number) : [Number.POSITIVE_INFINITY];
}
function newest(models: AgentModel[]): AgentModel | undefined {
  // Of two as new, the one that its company lists first.
  return models.reduce<AgentModel | undefined>((best, m) => {
    if (!best) return m;
    const [a, b] = [versionOf(m), versionOf(best)];
    for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
      const [x, y] = [a[i] ?? 0, b[i] ?? 0];
      if (x !== y) return x > y ? m : best;
    }
    return best;
  }, undefined);
}

const say = (m: AgentModel | undefined, p: AgentProvider, effort: string): Pick => ({
  model: m?.id ?? null,
  effort: (m ? m.efforts : p.efforts).includes(effort) ? effort : null,
});

/** The two that a provider's own list has for this. */
export function pairOf(p: AgentProvider): { quick: Pick; smart: Pick } {
  const large = p.models.filter((m) => !QUICK.test(`${m.id} ${m.name}`));
  const small = p.models.filter((m) => !large.includes(m));
  const smart = newest(large.filter((m) => BETWEEN.test(`${m.id} ${m.name}`))) ?? newest(large);
  return {
    quick: say(newest(small) ?? smart, p, "low"),
    smart: say(smart, p, "medium"),
  };
}

export interface Talk {
  text: string;
  /** Questions that were asked here before. */
  asked: number;
  /** Pages and other things that go along. */
  sources: number;
  /** Everything that is sent, in characters. */
  size: number;
}
const MANY = 3;
const LONG = 500;
const LARGE = 80_000;
/** Words of a question that takes some thinking. */
const THINKING =
  /\b(compare|contrast|versus|vs|trade-?offs?|pros and cons|analy[sz]e|evaluate|critique|prove|proof|derive|calculate|debug|refactor|algorithm|step[- ]by[- ]step|in depth|in detail|explain (?:why|how)|think (?:hard|carefully)|(?:make|write|draft) (?:me )?a (?:plan|strategy))\b|```/i;

/** Whether this is more than a quick question. */
export const isHard = (t: Talk): boolean =>
  t.asked >= MANY ||
  t.sources >= MANY ||
  t.size > LARGE ||
  t.text.length > LONG ||
  THINKING.test(t.text);
