/** The words sent for a research that looks things up, and what is made of the replies. */
import type { FoundPage } from "../../lib/commands/handoffs";
import { COVER_CHOICES, type Look, readLook } from "../notebook/library/naming";
import { siteName } from "../shell/sites";

const MOST_SEARCHES = 4;
const LONGEST_SEARCH = 160;
/** Pages of one site, so that no single one carries the whole research. */
const PER_SITE = 2;

export const planPrompt = (text: string, further: boolean) => `${text}

---
The user wrote this in Nagi, a browser, and it ${further ? "goes on with" : "starts"} a research. Nagi searches the web next, reads what it finds, and then asks you to write up what the pages say. Now only plan the searches. Do not answer the question yet and do not cite anything.${further ? " Search for what the earlier pages leave open, not for what they already say." : ""}
Reply in exactly this form and with nothing else:

**A title of at most six words that says what it is about**

Cover: colour, symbol

One or two sentences on what to look for.

- Search: words to type into a search engine

${COVER_CHOICES} Write two to ${MOST_SEARCHES} searches, each for another side of the question, and start each with "Search:" in English. The words of a search go to a public search engine, so never put names of private people, addresses, account details or anything else in them that the user would want to keep to themself. If it is not quite clear what to research, take the most likely meaning. Only if there is nothing to go on, ask one short question instead and write no "Search:" line.`;

export const REPORT_TEXT = "Write the research";
/** What it was called before Nagi wrote a research of its own. */
const EARLIER_TEXT = "Write up what the pages say";
export const isReport = (text: string) => text === REPORT_TEXT || text === EARLIER_TEXT;
export const reportPrompt = (text: string, about: string) => `${REPORT_TEXT}

---
The user began a research in Nagi, a browser, with these words: ${JSON.stringify(text)}
${about ? `It is about: ${about}\n` : ""}Nagi searched the web and read the pages attached below. They are your material. What you write now is the research itself, for the user's notebook: your own account of the question, thought through and put in your own words. It is not a digest of the pages.

Before you write, work these out for yourself, and do not write them down as a list: what the user really wants to know; what the pages show when they are put side by side; where they contradict each other, and which one deserves more trust and why; who has something to sell; and what follows from all of it that no single page says. Then come to a judgement.

Begin with that judgement, in two to four sentences that answer the question. Then make the case for it under "##" headings, each of which states a finding and not merely a topic. Order it by what matters to the user, never page by page. Compare, weigh, explain why things are as they are, and say what it means for the user. Do not retell a page, do not follow its wording, and quote only where the exact words matter. Use a table only to compare several things in several respects.

Cite the passage behind every fact you take from a page. What you conclude yourself has no citation: say that it is your reading, and how sure you are. Leave out pages that have nothing to do with the question, and do not fill gaps with guesses. End with the few things that stay open and would change your judgement. This is not a short answer: write as much as the question needs, usually 700 to 1500 words. Do not begin with a title.`;

export interface Plan {
  title: string | null;
  said: string;
  searches: string[];
  look: Look;
}

const SEARCH = /^\s*(?:[-*•–]|\d+[.)])?\s*[*_]*search(?:es)?[*_]*\s*:\s*[*_]*\s*(.+)$/i;
const COVER = /^\s*[-*_]*\s*cover[*_]*\s*:\s*(.+)$/i;
const plain = (line: string) =>
  line
    .replace(/^#{1,6}\s+/, "")
    .replace(/^["“*_`]+|["”*_`]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

export function readPlan(reply: string): Plan {
  const searches: string[] = [];
  const rest: string[] = [];
  let look: Look = { color: null, symbol: null };
  for (const line of reply.split("\n")) {
    const words = SEARCH.exec(line)?.[1];
    if (words === undefined) {
      const cover = COVER.exec(line)?.[1];
      if (cover) {
        look = readLook(cover);
        continue;
      }
      if (line.trim()) rest.push(line.trim());
      continue;
    }
    const found = plain(words).slice(0, LONGEST_SEARCH);
    const known = searches.some((s) => s.toLowerCase() === found.toLowerCase());
    if (found && !known && searches.length < MOST_SEARCHES) searches.push(found);
  }
  const [first = ""] = rest;
  const titled = /^(?:#{1,6}\s|\*\*.+\*\*$)/.test(first);
  return {
    title: titled ? plain(first).slice(0, 80) || null : null,
    said: rest.slice(titled ? 1 : 0).join(" "),
    ...{ searches, look },
  };
}

/** The addresses the person wrote themselves. One in a page or a reply is never opened. */
export const addressesIn = (text: string): string[] => [
  ...new Set(
    (text.match(/https?:\/\/[^\s<>"'“”]+/gi) ?? []).map((u) => u.replace(/[).,;:!?\]]+$/, "")),
  ),
];

const plainUrl = (url: string) =>
  url
    .replace(/^https?:\/\/(?:www\.)?/i, "")
    .replace(/#.*$/, "")
    .replace(/\/$/, "");
const siteOf = (url: string) => {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** The pages to try, best first: the first of every search, then the second, and so on. */
export function choosePages(
  results: { url: string; title: string }[][],
  known: string[],
  most: number,
): FoundPage[] {
  const seen = new Set(known.map(plainUrl));
  const sites = new Map<string, number>();
  const chosen: FoundPage[] = [];
  const longest = Math.max(0, ...results.map((r) => r.length));
  for (let at = 0; at < longest; at += 1) {
    for (const list of results) {
      const page = list[at];
      if (!page || chosen.length >= most) continue;
      const site = siteOf(page.url);
      const count = sites.get(site) ?? 0;
      if (seen.has(plainUrl(page.url)) || count >= PER_SITE) continue;
      seen.add(plainUrl(page.url));
      sites.set(site, count + 1);
      chosen.push({ ...waiting(page.url), title: page.title || siteName(page.url) });
    }
  }
  return chosen;
}
export const waiting = (url: string): FoundPage => ({
  ...{ url, title: siteName(url), state: "waiting" },
  ...{ why: null, sourceId: null },
});
