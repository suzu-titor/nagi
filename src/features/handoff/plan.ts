/** The words sent for a research that looks things up, and what is made of the replies. */
import type { FoundPage } from "../../lib/commands/handoffs";
import { siteName } from "../shell/sites";

const MOST_SEARCHES = 4;
const LONGEST_SEARCH = 160;
/** Pages of one site, so that no single one carries the whole research. */
const PER_SITE = 2;

export const planPrompt = (text: string, further: boolean) => `${text}

---
The user wrote this in Nagi, a browser, and it ${further ? "goes on with" : "starts"} a research. Nagi searches the web next, reads what it finds, and then asks you to write up what the pages say. Now only plan the searches. Do not answer the question yet and do not cite anything.${further ? " Search for what the earlier pages leave open, not for what they already say." : ""}
Reply in exactly this form and with nothing else:

**A title of at most eight words**

One or two sentences on what to look for.

- Search: words to type into a search engine

Write two to ${MOST_SEARCHES} such lines, each for another side of the question, and start each with "Search:" in English. The words of a search go to a public search engine, so never put names of private people, addresses, account details or anything else in them that the user would want to keep to themself. If it is not clear what to research, ask one short question instead and write no "Search:" line.`;

export const REPORT_TEXT = "Write up what the pages say";
export const reportPrompt = (text: string, about: string) => `${REPORT_TEXT}

---
The user began a research in Nagi, a browser, with these words: ${JSON.stringify(text)}
${about ? `It is about: ${about}\n` : ""}Nagi searched the web and read the pages attached below. Write the page for the user's notebook that says what they found. Begin with the answer in two or three sentences. Then go through what matters under "##" headings, in as much detail as the question needs, usually 400 to 900 words. This is a report, so it may be longer than an answer. Say where the pages disagree and how sure each claim is, and end with what stays open. Cite the passage behind every claim. If a page has nothing to do with the question, leave it out. Do not begin with a title.`;

export interface Plan {
  title: string | null;
  said: string;
  searches: string[];
}

const SEARCH = /^\s*(?:[-*•–]|\d+[.)])?\s*[*_]*search(?:es)?[*_]*\s*:\s*[*_]*\s*(.+)$/i;
const plain = (line: string) =>
  line
    .replace(/^#{1,6}\s+/, "")
    .replace(/^["“*_`]+|["”*_`]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

export function readPlan(reply: string): Plan {
  const searches: string[] = [];
  const rest: string[] = [];
  for (const line of reply.split("\n")) {
    const words = SEARCH.exec(line)?.[1];
    if (words === undefined) {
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
    searches,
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
