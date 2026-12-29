/**
 * Whether a message is about what is open beside it, decided from its words alone.
 * Nothing is asked of a model and nothing leaves the computer. It would rather miss
 * an odd phrasing than attach a page nobody mentioned: the page line says each time
 * what it decided, and the page can always be added or taken off by hand.
 */
export interface About {
  /**
   * "page": this page, by name. "this": whatever is being looked at, so the selected
   * text if there is some. "passage": only the selected text will do. "tabs": this
   * page together with other open ones.
   */
  what: "page" | "this" | "passage" | "tabs" | null;
  /** All open tabs, not just one other. */
  all: boolean;
  /** Asks for the gist, for which a selected word or two is not enough. */
  gist: boolean;
  /** What the answer is for. */
  then: "notebook" | "plan" | null;
}

const words = (list: string) => list.trim().split(/\s+/).join("|");

/** What a page is called. */
const PAGE = `(?:web ?|home ?|landing |blog |news ?|product |man )?(?:${words(`
  pages? site website webpage article post paper pdf documentation docs? document readme
  repo repository thread discussion video talk transcript story essay tutorial guide
  report recipe review newsletter spec specification rfc listing url link tab screen`)})`;
/** Parts of a page, which someone may have selected. */
const PART = words(`
  section part chapter paragraph sentence quote word term table chart graph figure diagram
  image list code function snippet example command error message formula equation proof
  definition argument claim line step text bit stuff thing point idea concept bug issue
  product study case problem theorem abstract introduction conclusion`);
const PASSAGE = `(?:(?:this|the|my) (?:passage|selection|highlight|(?:selected|highlighted) (?:text|part|passage|words?|bit|paragraph|section|code|lines?))|what (?:i|i've|i have) (?:just )?(?:selected|highlighted))`;
/** A few words may stand between "this" and what it names: "this long article". */
const FEW = "(?:[\\w'-]+ ){0,2}?";
const GIST = `summ?[ae]r[iy][sz]e|summ?[ae]ry|sum(?:ming)? up|tl;? ?dr|recap|gist|overview|outline|key (?:points?|takeaways?|findings|ideas|facts)|main (?:points?|ideas?|takeaways?|argument)|takeaways|highlights|boil`;
const ABOUT_IT = `${GIST}|explain|eli5|simplify|translate|paraphrase|rephrase|rewrite|critique|review|analy[sz]e|fact[- ]?check|check|verify|proofread|understand|describe|discuss|define|interpret|quiz me|teach me|walk me through|break(?: \\w+)? down|help me with|unpack|read|quote|cite|extract|list|find|pull|save|keep|clip|turn|convert|make sense of|tell me (?:more )?about|what do you think (?:of|about)`;
/** After a bare "this", the words that keep it standing on its own. */
const ALONE =
  "(?=$|[?.!,;)]| (?:is|are|was|were|mean|means|say|says|said|work|works|apply|applies|matter|matters|true|right|correct|reliable|legit|safe|worth|in|into|to|for|from|with|as|like|and|or|but|so|down|up|out|over|about|here|please|simply|briefly|quickly|again|using|still|also|just|even|yet|not|only|step|word|by|at|on|than|be|do|does|has|have|can|will|really|actually|exactly|all|mostly|relate|relates|compare|compares|affect|affects|tell|tells|suggest|suggests|show|shows|cover|covers|written|published|made|dated|useful|important|good|bad|biased|out-of-date|outdated)\\b)";

const re = (source: string) => new RegExp(source, "i");
const THIS_PAGE = re(`\\b(?:this|the (?:current|open|active)|the same) (?:${FEW})(?:${PAGE})\\b`);
/** "The article" is the open one, unless the message is about making it. */
const THE_PAGE = re(`\\bthe (?:${PAGE})\\b`);
/** What is done to a page that is there, never to one that is still to be made. */
const TAKEN_IN = `(?:summ?[ae]r[iy][sz]e|sum up|tl;? ?dr|recap|outline|explain|eli5|simplify|translate|paraphrase|rephrase|critique|review|analy[sz]e|fact[- ]?check|check(?: out)?|proofread|read|see|view|look at|scan|skim|understand|describe|access|quote|cite)`;
/** Said in a hurry, without "this" or "the": "summarize page", "article summary". */
const NO_ARTICLE = re(
  `\\b${TAKEN_IN}(?: me| up)? (?:(?:my|current|open|active|entire|whole|full) )*(?:${PAGE})\\b(?!'s)(?! (?:about|that|which|called|named|titled)\\b)|\\b(?:${PAGE}) (?:${GIST})\\b|\\bwhat(?:'s| is) on (?:my )?(?:${PAGE})\\b`,
);
/** Asked back when a page seems not to have come through. */
const CAN_SEE = re(
  "^(?:(?:and|so|but|ok|okay|hey|now)[, ]+)*(?:can|could|do|did) you (?:see|read|view|access|get|look at) (?:it|this|that|what i see|what i'm seeing)(?: (?:now|yet|too|again|or not|please))*[\\s.?!]*$",
);
const LOOKING = re(
  "\\b(?:what|the (?:thing|page|article|stuff|one)) (?:i'?m|i am|i was|we'?re|we are) (?:currently |now |just )?(?:reading|looking at|viewing|seeing|watching|on)\\b|\\b(?:on|from) (?:my|the) screen\\b|\\bwhat(?:'s| is) (?:open|on (?:the|my) screen)\\b",
);
const HERE = re(
  "\\b(?:says?|said|mentions?|mentioned|written|shown|described|listed|explained|discussed|stated|claimed|argued|happening|going on|being (?:said|argued|discussed)|the (?:main )?(?:point|argument|author|gist|idea)) here\\b|\\bwhat(?:'s| is| are) (?:the [\\w ]{1,30} )?here\\b|\\bwhat(?:'s| is) all this\\b|\\bon here\\b|\\baccording to (?:the author|this)\\b|\\bthe author(?:'s|s)?\\b(?! of\\b)|\\bwho (?:wrote|made|published) (?:this|it)\\b",
);
const NAMED_PART = re(`\\bthis (?:${FEW})(?:${PART})s?\\b`);
const PASSAGES = re(`\\b${PASSAGE}\\b`);
const BARE = re(
  `\\b(?:(?:${ABOUT_IT})(?: (?:me|us|all of|everything in|the point of|the point in))?|what(?:'s| is| are| was| does| did| do| would)|why(?:'s| is| does| did| would)|how(?:'s| is| does| did| would| do)|is|does|did|was|can|could|should|would|will|when was|who is|where is|where does|about|of|from|in|into|with|on|to|against|than|like|understand|got|get|trust|believe|using|break|boil|sum|walk me through|take|put) this${ALONE}`,
);
/** A verb and nothing else to do it to: "Summarize", "Key points, please", "Translate to German". */
const POLITE =
  "(?:(?:hey|hi|ok|okay|so|now|please|pls|just|quickly|briefly|can you|could you|would you|will you|i want you to|i need|i want|i'd like|give me|show me|write|make|get me|what are|what's|what is|list|a|an|the|quick|short|brief|long|detailed|simple|one[- ]\\w+|\\w+[- ](?:sentence|line|word|paragraph|bullet)s?)[, ]+)*";
const TAIL =
  "(?: (?:it|that|everything|this|all|all of it|of (?:it|this|that)|for me|please|pls|briefly|quickly|simply|clearly|again|in|into|to|as|with|using|for|at|and|like|under|max|at most|about|\\d+|one|two|three|four|five|six|ten|a|an|the|my|few|some|short|simple|simpler|plain|clear|more|less|detail|details|detailed|english|german|french|spanish|italian|portuguese|dutch|polish|russian|ukrainian|turkish|arabic|hebrew|hindi|chinese|japanese|korean|swedish|bullet|bullets|bullet points?|points?|sentences?|lines?|words?|paragraphs?|tables?|terms|language|steps?|minutes?|beginners?|beginner|kids?|child|children|student|students|expert|experts|layman|layperson|key|main|important|facts|dates|numbers|names|year|old|years|five-year-old))*";
const ONLY_VERB = re(
  `^${POLITE}(?:${GIST}|explain|eli5|simplify|translate|paraphrase|critique|analy[sz]e|fact[- ]?check|the important (?:parts|bits|points|things)|important (?:parts|bits|points))${TAIL}[\\s.!?]*$`,
);

const TOGETHER = re(
  "\\b(?:compar(?:e|es|ed|ing|ison)|differ(?:s|ence|ences|ent|ently)?|contrast|versus|vs\\.?|side by side|in common|agree|disagree|better|combine|merge|across|between|both|together|says?|mentions?|covers?|about|summari[sz]e|which|find|read)\\b",
);
const OTHER_TAB = re(
  "\\b(?:(?:my|these|the|both|all|open|other|two|three)(?: \\w+)? tabs|(?:other|next|second|neighbou?ring|left|right)(?: open)? (?:tab|page|article|site|paper|post|document|doc|one))\\b|\\bboth (?:pages|articles|sites|papers|posts|documents|docs)\\b|\\b(?:these|the|my|all) (?:two |three |open )+(?:pages|articles|sites|papers|posts|documents|docs)\\b|\\bthese (?:pages|articles|sites|papers|posts|documents|docs)\\b",
);
const ALL_TABS = re(
  "\\b(?:all|every|each|these three)\\b[\\w ]*\\b(?:tabs?|pages)\\b|\\b(?:my|the|these) (?:other )?(?:open )?tabs\\b",
);

const NOTEBOOK =
  /\b(?:save|add|keep|put|store|write|copy|collect|jot|note|file|clip|record|capture)\b.*\b(?:in|into|to|down in|for) (?:my |the |a |our )?(?:new )?(?:notebooks?|notes)\b/i;
/** What is kept from reading, as opposed to words of the person's own. */
const KEPT =
  /\b(?:findings?|points?|facts?|takeaways?|ideas?|quotes?|highlights|important|key|main|best|relevant|useful|interesting|summary|what matters|the (?:gist|numbers|dates|names|steps|essentials)|everything|this|it|that)\b/i;
const FROM_REPLY =
  /\b(?:your|last|previous|above|that|this|the) (?:answer|reply|response|explanation|comparison|plan)\b/i;
const PLAN =
  /\b(?:(?:implementation|build|coding|development|technical|migration|integration|work|action|project) (?:plan|steps|tasks|spec|brief)|(?:into|as) (?:a |an |some )?(?:[\w-]+ ){0,2}(?:plan|tasks|to-?do list|checklist|spec|brief)|plan (?:for|to) (?:build|implement|integrat|migrat|port|add)\w*|(?:write|make|create|draft|prepare) (?:me )?an? (?:[\w-]+ ){0,2}plan)\b/i;

/** Making or changing a page of one's own is not reading one. */
const MAKING =
  /\b(?:write|make|create|build|design|draft|generate|code|develop|fix|change|update|edit|rename|style|restyle|redesign|refactor|delete|remove|move|add(?: \S+){1,5} to|deploy|publish|start|finish|improve|speed up)\b(?: up)?(?: on)? (?:the|this)\b(?! (?:difference|connection))/i;
/** In a build, "this page" is one of the project's unless the message says to go by it. */
const GO_BY =
  "(?:based on|according to|as (?:described|shown|explained|documented|specified|written) (?:in|on|by)|described (?:in|on|by)|documented (?:in|on)|shown (?:in|on)|explained (?:in|on)|explains?|describes?|follow(?:ing)?|go(?:ing)? by|implement|from|per|using|use|with(?: the help of)?|like|turn|convert|read(?:ing)?|see|look at|looking at|check|summari[sz]e|consult|refer(?:ring)? to|match(?:ing)?|apply|what)";
const READING = words(
  "article documentation docs? tutorial guide pdf paper post spec specification rfc reference page site website webpage thread readme repo repository report video recipe",
);
const BUILD_FROM = re(
  `\\b${GO_BY} (?:the )?(?:steps |instructions |advice |example |examples |design |api |approach |code |rules |section )?(?:(?:in|on|from|of) )?this (?:${FEW})(?:${READING})\\b`,
);
const BUILD_AS_HERE = re(
  `\\b(?:what|as|like|how) this (?:${FEW})(?:${READING}) (?:says|describes|shows|explains|does|suggests|recommends)\\b|\\b(?:open|current) (?:web ?page|tab)\\b|\\bpage (?:i'?m|i am) (?:reading|looking at|on)\\b|\\bwhat i'?m (?:reading|looking at)\\b`,
);

/** A quotation holds someone else's words, and code means something else by them. */
const unquoted = (text: string) =>
  text
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/`[^`\n]*`|"[^"\n]*"|“[^”\n]*”|«[^»\n]*»/g, " x ")
    .replace(/[’‘]/g, "'");

/** "Explain this: …" with the text right there is about that text. */
const bringsOwnText = (text: string) =>
  /\bthis[^.:?!\n]{0,24}:\s*\S+(?:\s+\S+){1,}/i.test(text) || /:\s*\n\s*\S/.test(text);

/** Words that stand in many titles and many questions, and say nothing about either. */
const EVERYDAY = new Set(
  `about after again also answer answers account article best better book build change check
  code come complete could create data days does down draft easy email every example examples
  file find first free from full give good guide have help here home into just know latest
  learn learning like list login long look made mail make many message more most much name need
  news next official online open other over page part people place plan post price product
  question questions read results review right same search should show sign site some start
  team tell text than that their them then there these they thing things think this those time
  tips today tools tutorial under updated update using version very video view want watch ways
  website welcome were what when where which while will with without word words work world would
  write year years your yours`.split(/\s+/),
);
const telling = (text: string) =>
  (text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter((word) => !EVERYDAY.has(word));
/**
 * "crossing" and "crossed" are "cross", and "tides" is "tide". Only endings of grammar come off:
 * "press" is not "pressure", and "state" is not "statement".
 */
const root = (word: string) =>
  word
    .replace(/^(\p{L}{3,})(?:ing|ed|(?<=ss|sh|ch|x|z)es|(?<!s)s)$/u, "$1")
    .replace(/^(\p{L}{3,})e$/u, "$1");
/** Something new to be written needs no page, even if it is about the same thing. */
const NEW_WORK =
  /^(?:(?:please|can you|could you|help me|i want to|let's) )*(?:write|draft|compose|generate|create|make|build|code|imagine|invent|come up with|brainstorm)\b/i;

/**
 * Whether a question speaks of what the page is called: "when can I cross?" beside
 * "Crossing the harbour sill". The name of the site at the end of a title does not count.
 */
export function namesPage(message: string, title: string): boolean {
  const text = unquoted(message).trim();
  if (!text || NEW_WORK.test(text) || bringsOwnText(text)) return false;
  const parts = title.split(/\s+[-|·•—–:]\s+/);
  const names = telling((parts.length > 1 ? parts.slice(0, -1) : parts).join(" "));
  const called = new Set(names.map(root));
  return telling(text).some((word) => called.has(root(word)));
}

/** How often each telling word stands in a text. */
export type Vocabulary = ReadonlyMap<string, number>;
export function vocabulary(text: string): Vocabulary {
  const counts = new Map<string, number>();
  for (const word of telling(text)) counts.set(root(word), (counts.get(root(word)) ?? 0) + 1);
  return counts;
}

/** The telling words of a question, or none when it is not one that a page could answer. */
function askedFor(message: string): string[] {
  const text = unquoted(message).trim();
  if (!text || NEW_WORK.test(text) || bringsOwnText(text)) return [];
  return [...new Set(telling(text).map(root))];
}
/** Whether it is worth looking at the page's own words to tell. */
export const couldBeAbout = (message: string) => askedFor(message).length > 0;

/** A word that a page is about comes back in it. One on its own has to come back more often. */
const COMES_BACK = 2;
const IS_THE_SUBJECT = 4;
/**
 * Whether a question is asked in the words of the page itself: "how often does basil want
 * water?" beside an article on growing herbs. Most of what it speaks of has to be there, more
 * than in passing, so a long page is not about everything.
 */
export function speaksOf(message: string, page: Vocabulary): boolean {
  const asked = askedFor(message);
  const times = asked.map((word) => page.get(word) ?? 0);
  const [only] = times;
  if (times.length === 1 && only !== undefined) return only >= IS_THE_SUBJECT;
  const found = times.filter((n) => n >= COMES_BACK).length;
  return found >= 2 && found * 2 >= times.length;
}

export function aboutPage(message: string, building = false): About | null {
  const text = unquoted(message).trim();
  if (!text) return null;
  const line = text
    .replace(/\s+/g, " ")
    // As people type: "whats this about", "can u see the page".
    .replace(/\b(what|who|how|where|why)s\b/gi, "$1's")
    .replace(/\bu\b/gi, "you");
  const find = (what: About["what"], then: About["then"] = null): About => ({
    ...{ what, then, gist: re(`\\b(?:${GIST})\\b`).test(line) },
    all: what === "tabs" && ALL_TABS.test(line),
  });
  const plan = PLAN.test(line) ? "plan" : null;

  if (building) {
    if (PASSAGES.test(line)) return find("passage", plan);
    if (OTHER_TAB.test(line) && /\btabs?\b/i.test(line)) return find("tabs", plan);
    return BUILD_FROM.test(line) || BUILD_AS_HERE.test(line) ? find("page", plan) : null;
  }

  const kept = NOTEBOOK.test(line);
  if (kept && FROM_REPLY.test(line)) return find(null, "notebook");
  const then = kept ? "notebook" : plan;
  if (PASSAGES.test(line)) return find("passage", then);
  if (OTHER_TAB.test(line) && TOGETHER.test(line)) return find("tabs", then);
  if (THIS_PAGE.test(line) || LOOKING.test(line)) return find("page", then);
  if (THE_PAGE.test(line) && !MAKING.test(line)) return find("page", then);
  if (CAN_SEE.test(line)) return find("page", then);
  if (NO_ARTICLE.test(line) && !MAKING.test(line) && !/:\s*\S+\s+\S/.test(line)) {
    return find("page", then);
  }
  if (kept) return KEPT.test(line) ? find("page", then) : null;
  if (bringsOwnText(text)) return null;
  if (NAMED_PART.test(line) || BARE.test(line) || HERE.test(line)) return find("this", then);
  return ONLY_VERB.test(line) ? find("page", then) : null;
}
