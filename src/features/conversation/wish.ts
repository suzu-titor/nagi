/**
 * Whether a message asks Nagi to start a research or a build, decided from the person's own
 * words alone. A page or a reply can never start one. The line above the message says what
 * Send will do, so a wrong guess is seen before anything happens.
 */
export interface Wish {
  kind: "research" | "build";
  /** What the words say it is about: the page, what was said here, or both. */
  page: boolean;
  talk: boolean;
  /** What is left when the request itself is taken away: "how tides work". */
  topic: string;
  /** For a research: what to build from it afterwards, in the person's words. */
  next: string | null;
  /** Separate requests, always shown with the research first in the sheet. */
  parallel?: { research: string; build: string; buildTopic: string };
  beforeNext?: string;
}

/** As people type it in a hurry. */
const RESEARCH = "(?:research|resarch|reserch|resaerch|reasearch|reaserch|researh|resaearch)";
const SESSION = "(?:session|sesh|sess|project|task|mode|conversation|convo|chat|thread|run)";
const BEGIN =
  "(?:start|begin|open|launch|kick off|create|make|set up|spin up|fire up|do|run|conduct|get going (?:on|with))";
const A = "(?:me |up |us )?(?:a |an |some |the |another |one )?";
const HOW =
  "(?:(?:new|deep|deeper|quick|thorough|proper|full|web|online|little|small|big|serious|separate|bit of) )*";
/** The start of what is asked, past any politeness. */
const POLITE =
  "(?:(?:hey|hi|ok|okay|so|now|then|and|also|just|please|pls|plz|nagi|claude|grok|agent|ai|go|go ahead and|go and|can you|can we|could you|could we|would you|will you|i want you to|i want to|i'd like you to|i'd like to|i need you to|you should|let's|lets|let us|tell (?:it|the agent|the ai) to)[, ]+)*";
const AT = `(?:^|[.!?\\n;:,]\\s*|\\b(?:and|then|also) )${POLITE}`;
/** After these the words name a thing rather than ask for work. */
const NOT_A_THING =
  "(?! ?(?:papers?|articles?|questions?|proposals?|plans?|assistants?|agents?|tools?|apps?|pages?|reports?|summar(?:y|ies)|topics?|methods?|labs?|shows|says|suggests|scripts?|pipelines?|systems?|servers?|files?|configs?|configuration|process(?:es)?|numbers?|errors?|steps?)\\b)";

const re = (source: string) => new RegExp(source, "i");
const RESEARCHES = [
  re(`${AT}${BEGIN} ${A}${HOW}${RESEARCH}(?: ${SESSION})?\\b${NOT_A_THING}`),
  re(
    `${AT}${RESEARCH} (?!is\\b|was\\b|on its own\\b)(?=\\S)${NOT_A_THING.replace("(?! ?", "(?!")}`,
  ),
  re(`${AT}(?:${BEGIN} ${A})?deep[- ]dive(?: ${SESSION})?\\b`),
  re(
    `${AT}(?:look|search)(?: (?:this|that|it|these|them))?(?: up)? (?:on(?:line| the (?:web|internet|net)))\\b(?: for| about)?`,
  ),
  re(`${AT}search the (?:web|internet|net)\\b(?: for| about)?`),
  re(
    `${AT}(?:take|send|move|bring|hand|turn|make|pass) (?:this|that|it|these|everything|all of (?:this|it))(?: \\w+)?(?: over)? (?:in)?to ${A}${RESEARCH}(?: ${SESSION})?\\b${NOT_A_THING}`,
  ),
];
const BUILDS = [
  re(
    `${AT}(?:start|begin|open|launch|kick off|spin up|fire up|set up) ${A}${HOW}(?:build(?:ing)?|coding)(?: ${SESSION})?\\b${NOT_A_THING}`,
  ),
  re(`${AT}${BEGIN} ${A}${HOW}(?:build(?:ing)?|coding) ${SESSION}\\b`),
  re(
    `${AT}(?:take|send|move|bring|hand|pass) (?:this|that|it|these|everything|all of (?:this|it))(?: \\w+)?(?: over)? to (?:the )?build(?:er| mode| ${SESSION})?\\b${NOT_A_THING}`,
  ),
  re(
    `${AT}build (?:this|that|it)(?: (?:for me|out|up|please|pls|now|in build))*(?=\\s*(?:$|[.!?,;]|(?:with|using|as|in|into|from|based)\\b))`,
  ),
  re(
    `${AT}build (?:me |us )?(?:a|an|the|my|something)\\b[^.!?\\n]{0,80}\\b(?:like|from|based (?:on|off)|out of|off|around) (?:of )?(?:the (?:one|ones) (?:on|in|from) )?(?:this|that|it|the (?:page|site|website|article|convo|conversation|chat))\\b`,
  ),
];

/** What a program is called. Only these make "build me a …" a wish by itself. */
const PROGRAM =
  "(?:(?:web|mobile|phone|desktop)[- ]?)?(?:apps?|applications?|websites?|web ?pages?|sites?|homepages?|landing pages?|tools?|games?|dashboards?|extensions?|programs?|bots?|prototypes?|widgets?|calculators?|simulators?|generators?|trackers?|planners?|timers?)";
/** These are as often something to write, so they count only after "build". */
const BUILT = `(?:${PROGRAM}|pages?|checklists?|quiz(?:zes)?|scripts?|blogs?|shops?|portfolios?|calendars?|clocks?|forms?|lists?|libraries|library|cli)`;
/** The thing itself, and not "a website logo". */
const THING_ENDS =
  "(?=\\s*(?:$|[.,;:!?()]|(?:that|which|where|for|to|with|about|like|from|using|in|on|and|or|based|so|out|of|showing|called|named|please|pls)\\b))";
const SOME =
  "(?:me |us )?(?:a|an|my|our|some|the)\\s+(?:(?!(?:of|for|about|on|with|that|to|from|like|and)\\b)[\\w'’-]+\\s+){0,6}?";
const MAKES = `(?:(?:build|code|develop|program) ${SOME}${BUILT}|(?:make|create|design) ${SOME}${PROGRAM})${THING_ENDS}`;
BUILDS.push(re(`${AT}${MAKES}`));
const MADE = re(MAKES);
/** What comes after a research: "…, then build a planner", "… and make a website for it". */
const THEN =
  "(?:[,;.]?\\s+(?:and )?(?:then|after (?:that|this)|afterwards|use (?:it|that|this|(?:the|your) (?:findings|results)) to),?\\s+(?:please )?)";
const NEXT = [
  re(`${THEN}((?:build|code|develop|program)\\s+\\S[\\s\\S]*)$`),
  re(`(?:${THEN}|[,;.]\\s+(?:and )?|\\s+and\\s+)(${MAKES}[\\s\\S]*)$`),
  re("(?:[,;.]\\s+(?:and )?|\\s+and\\s+)(build (?:this|that|it)\\b[\\s\\S]*)$"),
];

const PAGE =
  /\b(?:(?:this|the|that|my|current|open) (?:[\w-]+ ){0,2}?(?:pages?|sites?|websites?|webpages?|articles?|tab|post|paper|pdf|video|docs?|documentation|document|repo|repository|blog|recipe|tutorial|guide|listing)|(?:page|site|website|webpage|article|tab) (?:i'?m|i am|we'?re|that'?s)|(?:off|on|from|of|with|using) (?:website|webpage|page|article|site)|what i'?m (?:reading|looking at)|what'?s (?:open|on (?:the )?screen)|(?:convo|conversation|chat) (?:and|or|\+|&) (?:website|webpage|page|article|site)|(?:website|webpage|page|article|site) (?:and|or|\+|&) (?:convo|conversation|chat))\b/i;
const TALK =
  /\b(?:conversations?|convos?|chats?|discussions?|(?:what|everything|all|things|stuff) (?:that )?(?:we|you|i)(?:'ve| have)?(?: just| already| been)* (?:discuss|talk|sa(?:id|y)|told|tell|figur|found|find|wrote|cover|agree|decid|gone over|went over)\w*|(?:your|the|that|this|last|previous|above) (?:last |previous )?(?:answers?|repl(?:y|ies)|response|plan)|above|so far)\b/i;
const ALL =
  /\b(?:both|everything(?: here)?(?! (?:that )?(?:we|you|i)\b)|all (?:of )?(?:this|that|it)|(?:any|the|this|full|whole|all(?: the)?) context)\b/i;
const THIS = /\b(?:this|that|it|these|here)\b/i;
const AT_FIRST = /^(?:this|that|it|these|here)\b(?!'s)/i;
/** What only joins the request to its topic. */
const JOIN =
  /^(?:[\s,.:;-]+|(?:for me|please|pls|now|based (?:on|off)(?: of)?|off(?: of)?|about|around|regarding|concerning|with|using|from|for|on|into|in|of|to|and|find out|see|figure out|look into|which|that)\b)+/i;

/** A quotation holds someone else's words, and code means something else by them. */
const unquoted = (text: string) =>
  text
    .replace(/```[\s\S]*?(?:```|$)/g, (words) => " ".repeat(words.length))
    .replace(/`[^`\n]*`|"[^"\n]*"|“[^”\n]*”|«[^»\n]*»/g, (words) => " ".repeat(words.length))
    .replace(/[’‘]/g, "'");

/** The same for words that are to be built because the person chose Build, whatever they say. */
export function buildWish(words: string): Wish {
  const found = wishIn(words);
  if (found?.kind === "build") return found;
  const said = unquoted(words);
  const all = ALL.test(said);
  const page = PAGE.test(said) || all;
  const talk = TALK.test(said) || all;
  return { kind: "build", page, talk, topic: words.trim().slice(0, 200), next: null };
}

export function wishIn(whole: string): Wish | null {
  // The same length as the message, so that the topic can be cut out of what was typed.
  const said = unquoted(whole);
  const pair = separate(whole, said);
  if (pair) return pair;
  const start = RESEARCHES.map((r) => r.exec(said)).find((m) => m !== null);
  const after = start
    ? NEXT.map((r) => r.exec(said)).find((m) => m && m.index > start.index)
    : null;
  const until = after ? after.index : whole.length;
  const wish = simple(whole.slice(0, until), said.slice(0, until));
  const next = after?.[1];
  if (!wish || !next || wish.kind !== "research") return wish;
  return {
    ...wish,
    beforeNext: whole.slice(0, until).trim(),
    next: whole.slice(whole.length - next.length).trim(),
  };
}

// Check both requests independently. A mention in a title, a quotation or a
// subordinate clause cannot be the second request.
const DIVIDE =
  /(?:[,;.!?]\s*|\n+|\s+)(?:(?:and\b|&|\+)\s*)?(?:(?:also|separately|while (?:you(?:'re| are|re)|ur) at it|in parallel)\b[, ]*)?/gi;
const DEPENDS =
  /\b(?:from|with|using|based (?:on|off)|about|for) (?:it|that|this|them|those|(?:the |your |these )?(?:findings|results|research))\b|\bbuild (?:it|that|this)\b/i;
const startsWith = (patterns: RegExp[]) => patterns.map((pattern) => re(`^(?:${pattern.source})`));
const firstBuild = startsWith(BUILDS);
const firstResearch = startsWith(RESEARCHES);

function separate(whole: string, said: string): Wish | null {
  for (const cut of said.matchAll(DIVIDE)) {
    const join = cut[0];
    if (!join.trim() && !join.includes("\n")) continue;
    const at = cut.index + join.length;
    const tail = said.slice(at);
    const sequence = /^(?:then|afterwards|after (?:that|this))\b[, ]*/i.exec(tail);
    const request = tail.slice(sequence?.[0].length ?? 0);
    const researchFirst = firstBuild.some((pattern) => pattern.test(request));
    if (!researchFirst && !firstResearch.some((pattern) => pattern.test(request))) continue;
    const left = whole.slice(0, cut.index).trim();
    const right = whole.slice(at + (sequence?.[0].length ?? 0)).trim();
    const a = simple(left, unquoted(left));
    const b = simple(right, unquoted(right));
    if (!a || !b || a.kind === b.kind) continue;
    const explicit = /also|separately|while|parallel|[&+\n]/i.test(join);
    if (researchFirst && (sequence || DEPENDS.test(request))) {
      // Keep the existing parser for a chain, including its exact cut before "then".
      if (NEXT.some((r) => r.test(said))) return null;
      return { ...a, beforeNext: left, next: right };
    }
    if (sequence || (researchFirst && !explicit && NEXT.some((r) => r.test(said)))) return null;
    const [research, build] = researchFirst ? [left, right] : [right, left];
    return {
      kind: "research",
      page: a.page || b.page,
      talk: a.talk || b.talk,
      topic: (researchFirst ? a : b).topic,
      next: null,
      parallel: { research, build, buildTopic: (researchFirst ? b : a).topic },
    };
  }
  return null;
}

function simple(message: string, text: string): Wish | null {
  const find = (all: RegExp[]) => all.map((r) => r.exec(text)).filter((m) => m !== null)[0] ?? null;
  const research = find(RESEARCHES);
  const build = find(BUILDS);
  if (!research && !build) return null;
  const kind = research && (!build || research.index <= build.index) ? "research" : "build";
  const asked = (kind === "research" ? research : build) as RegExpExecArray;
  const after = message.slice(asked.index + asked[0].length);
  const rest = after.replace(JOIN, "");
  // "Into tools, what makes it good" is about the tools. "On it" is about what is here.
  const pointed =
    THIS.test(asked[0]) ||
    AT_FIRST.test(rest) ||
    /\b(?:based (?:on|off)(?: of)?|from|using) (?:this|that|it|these)\b/i.test(rest);
  const said = `${asked[0]} ${text.slice(asked.index + asked[0].length)}`;
  // "Start a chat" names what is started, not what was said in it.
  const about = said.slice(asked[0].length);
  const all = ALL.test(said);
  const page = PAGE.test(text) || all;
  const talk = TALK.test(about) || all || TALK.test(text.slice(0, asked.index));
  const names = kind === "build" && MADE.test(asked[0]);
  const bare = !page && !talk && !names && (pointed || !/[\p{L}\p{N}]/u.test(rest));
  const pointer = page || talk || bare;
  const topic = pointer
    ? (/\b(?:about|on|into|how|why|what|whether|which) (?!(?:this|that|it|the|these|we|my|our|website|convo)\b).{4,}/i
        .exec(rest)?.[0]
        .replace(/^(?:about|on|into) /i, "") ?? "")
    : names
      ? thingIn(message.slice(asked.index))
      : rest;
  return {
    kind,
    page: page || bare,
    talk: talk || bare,
    topic: topic.replace(/[\s.!?]+$/, "").trim(),
    next: null,
  };
}

/** "Please build me a herb planner that waters" without how it is asked for. */
const thingIn = (words: string) =>
  words
    .replace(/^[\s.,;:!?]+/, "")
    .replace(new RegExp(`^(?:(?:and|then|also) )?${POLITE}`, "i"), "")
    .replace(/^(?:build|code|develop|program|make|create|design|start|open)\s+/i, "")
    .replace(/^(?:me|us)\s+/i, "")
    .replace(/^(?:a|an|my|our|some|the)\s+/i, "");

/** A short name for what is to be built: "a herb planner like this one" is "Herb planner". */
export function nameOfBuild(words: string): string {
  const thing = thingIn(unquoted(words))
    // "A page with a checklist" is about the checklist.
    .replace(
      /^(?:\w+ )?(?:page|website|site|app|tool|program) with (?:an? |my |our |some |the )?/i,
      "",
    )
    .split(
      /[.,;:!?()\n]|\s(?:that|which|where|for|with|about|like|from|using|based|so|out|showing|and|to|in|on)\s/i,
    )[0]
    ?.replace(/[\\/*?"<>|]/g, "")
    .trim()
    .split(/\s+/)
    .slice(0, 5)
    .join(" ")
    .slice(0, 40);
  if (!thing || /^(?:this|that|it|these|build|building|coding|new)\b/i.test(thing)) return "";
  return thing.charAt(0).toUpperCase() + thing.slice(1);
}
