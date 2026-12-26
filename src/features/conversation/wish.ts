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
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/`[^`\n]*`|"[^"\n]*"|“[^”\n]*”|«[^»\n]*»/g, (words) => " ".repeat(words.length))
    .replace(/[’‘]/g, "'");

export function wishIn(message: string): Wish | null {
  // The same length as the message, so that the topic can be cut out of what was typed.
  const text = unquoted(message);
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
  const bare = !page && !talk && (pointed || !/[\p{L}\p{N}]/u.test(rest));
  const pointer = page || talk || bare;
  const topic = pointer
    ? (/\b(?:about|on|into|how|why|what|whether|which) (?!(?:this|that|it|the|these|we|my|our|website|convo)\b).{4,}/i
        .exec(rest)?.[0]
        .replace(/^(?:about|on|into) /i, "") ?? "")
    : rest;
  return {
    kind,
    page: page || bare,
    talk: talk || bare,
    topic: topic.replace(/[\s.!?]+$/, "").trim(),
  };
}
