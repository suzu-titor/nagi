import { describe, expect, it } from "vitest";
import { aboutPage, namesPage, speaksOf, vocabulary } from "./about";

const what = (text: string, building = false) => aboutPage(text, building)?.what ?? null;

describe("questions about the page", () => {
  // The first one was really asked, and went out without the page.
  it.each([
    "summarize page",
    "Summarize page",
    "summarise article pls",
    "sumarize page",
    "summerize the page",
    "page summary",
    "quick article summary",
    "explain page",
    "translate page to arabic",
    "read page",
    "summarize my page",
    "summarize whole page",
    "can u see the page",
    "can you see my page?",
    "can you see it?",
    "can u see it now",
    "whats this page about",
    "whats on page",
    "fact check article",
    "summarize page for me in 3 lines",
  ])("in a hurry: %s", (text) => {
    expect(what(text)).toBe("page");
  });
  it.each([
    "write a page about humanoid androids and how we can create robots",
    "make a summary page",
    "read an article about bees",
    "find pages about tides",
    "add a page to the site map",
    "summarize article: The tide rises twice a day.",
    "hey claude",
    "what is a landing page?",
    "review pull requests",
    "can you see why it fails when the sun sets?",
    "how do I translate a website?",
    "u there?",
  ])("not about it: %s", (text) => {
    expect(what(text)).toBeNull();
  });
  it.each([
    "Summarize this page.",
    "summarise this page",
    "Can you summarize this article for me?",
    "Summarize this",
    "summarize",
    "Please summarize",
    "TL;DR",
    "tldr please",
    "Give me the key points",
    "Give me a quick summary",
    "What are the main takeaways?",
    "Summarize in three bullet points",
    "Explain in simple terms",
    "Translate to German",
    "Give me a one-paragraph summary",
    "What is this page about?",
    "What's this site?",
    "Is this website trustworthy?",
    "Who wrote this article, and when?",
    "What does this long blog post say about costs?",
    "What does the article say about Paris?",
    "According to the docs, how do I set a timeout?",
    "Does the documentation mention rate limits?",
    "Explain what I'm reading",
    "Help me understand what I am looking at",
    "What's on my screen?",
    "Which licence does this repo use?",
    "Turn this documentation into an implementation plan",
    "List every date on this page as a table",
    "What did the speaker mean in this video?",
    "Find the prices on the current page",
    "Quiz me on this chapter of the tutorial",
    "What does this pdf conclude?",
    "Is there anything on this page about refunds?",
    "how do i make this page load faster",
  ])("%s", (text) => {
    expect(["page", "this"]).toContain(what(text));
  });

  it.each([
    "Explain this",
    "explain this to me like I'm five",
    "What does this mean?",
    "what is this",
    "Is this true?",
    "Why is this important?",
    "Translate this into French",
    "Explain this paragraph",
    "What does this error mean?",
    "How does this code work?",
    "Can you break this down?",
    "Is this still correct in 2026?",
    "What is being argued here?",
    "What do you think of this?",
    "How does this compare to Rust?",
  ])("prefers what is selected: %s", (text) => {
    expect(what(text)).toBe("this");
  });

  it.each([
    "Explain this passage",
    "What does the selected text mean?",
    "Translate the highlighted part",
    "Rewrite what I selected in plain English",
    "Summarize this selection",
  ])("needs a selection: %s", (text) => {
    expect(what(text)).toBe("passage");
  });
});

describe("questions about several tabs", () => {
  it.each([
    ["Compare this page with my other open tab", false],
    ["compare this with the other tab", false],
    ["How does this article differ from the one in my other tab?", false],
    ["Compare these two pages", false],
    ["What do both articles agree on?", false],
    ["Compare my open tabs", true],
    ["Compare all my tabs", true],
    ["What is the difference between these tabs?", true],
    ["Which of these pages is better, side by side?", false],
  ])("%s", (text, all) => {
    expect(aboutPage(text)).toMatchObject({ what: "tabs", all });
  });
});

describe("what the answer is for", () => {
  it.each([
    ["Save the important findings into my notebook", "page", "notebook"],
    ["Add the key facts from this page to my notes", "page", "notebook"],
    ["Put a summary in my notebook", "page", "notebook"],
    ["Save your last answer to my notebook", null, "notebook"],
    ["Turn this documentation into an implementation plan", "page", "plan"],
    ["Make an implementation plan from this page", "page", "plan"],
    ["Turn this guide into a checklist", "page", "plan"],
    ["Summarize this page", "page", null],
  ])("%s", (text, page, then) => {
    expect(aboutPage(text)).toMatchObject({ what: page, then });
  });
});

describe("messages that are not about the page", () => {
  it.each([
    "write a page about tides",
    "Write me an article on tidal power",
    "Create a landing page for a bakery",
    "How do I build a website?",
    "Write the page about tides",
    "What's the weather this week?",
    "What should I cook this evening?",
    "How many people live in Oslo?",
    "Explain quantum tunnelling",
    "Summarize the causes of World War I",
    "Translate good morning to Japanese",
    "Is Rust faster than Go?",
    "What is a tide?",
    "How do web pages load?",
    "Explain how PDF files work",
    "Give me five names for a cat",
    "What does “this page intentionally left blank” mean?",
    "Explain this: water boils at a lower temperature on a mountain",
    "Translate this to German:\nThe ferry leaves at nine.",
    "Remind me to call the bank this afternoon",
    "Add milk to my shopping list",
    "Write notes for my chemistry class",
    "What is the main page of a newspaper called?",
    "thanks!",
    "Who won the match?",
    "This time, use shorter sentences",
    "I like this better than the first version",
    "Who was the author of Dune?",
    "How do I close all tabs in Firefox?",
    "Fix this: my printer says paper jam",
    "Save me some money tips",
    "",
  ])("%s", (text) => {
    expect(aboutPage(text)).toBeNull();
  });
});

describe("in a message that asks for a change", () => {
  it.each([
    "Build what this page describes",
    "Implement this spec",
    "Follow this tutorial, but in TypeScript",
    "Add dark mode as described in this article",
    "Turn this documentation into an implementation plan",
    "Use the approach from this blog post",
    "Set up the client according to this documentation",
    "Do it like on the page I'm reading",
    "Port the example from this guide",
  ])("goes by the open page: %s", (text) => {
    expect(what(text, true)).toBe("page");
  });

  it.each([
    "Make this page responsive",
    "Fix this bug",
    "Update the docs",
    "Add a page about tides",
    "Explain this function and simplify it",
    "Rename this file",
    "Write a README",
    "Update this documentation",
    "Make this faster",
    "Change the title of this page",
    "Summarize",
    "Translate the site to German",
  ])("is about the project: %s", (text) => {
    expect(aboutPage(text, true)).toBeNull();
  });
});

describe("questions in the page's own words", () => {
  it.each([
    ["When can I cross, and what if there is swell?", "Crossing the harbour sill"],
    ["how high do tides get", "Tide - Wikipedia"],
    ["is the macbook worth it", "MacBook Air review: thinner again | The Verge"],
    ["who won the marathon?", "Berlin Marathon 2026 – results"],
  ])("%s beside %s", (question, title) => {
    expect(namesPage(question, title)).toBe(true);
  });
  it.each([
    ["what should I cook tonight?", "Crossing the harbour sill"],
    ["is wikipedia free?", "Tide - Wikipedia"],
    ["write a poem about tides", "Tide - Wikipedia"],
    ["how do I make a website?", "Home page"],
    ["what is the best way to learn this language?", "Best tools for learning online"],
    ["hello there", "Inbox (3) - Mail"],
    ["how do I press flowers?", "Pressure cooking basics"],
    ["what class is this for?", "Classic literature"],
    ["what is the state of the economy?", "Statement of account"],
    ["", "Tide"],
    ["anything", ""],
  ])("not: %s beside %s", (question, title) => {
    expect(namesPage(question, title)).toBe(false);
  });
});

describe("questions in the words of the page itself", () => {
  const herbs = vocabulary(
    `Basil wants water as soon as the soil is dry, about every two days in summer. Water basil
     at the root. Thyme and rosemary need six hours of sun, and thyme dries out last. The author
     cooked dinner in Oslo once. Basil, basil: keep it on the sill.`,
  );
  it.each([
    "How often does basil want water?",
    "should I be watering the basil at night",
    "basil?",
  ])("about it: %s", (question) => {
    expect(speaksOf(question, herbs)).toBe(true);
  });
  it.each([
    "How many people live in Oslo?",
    "what should I cook for dinner tonight?",
    "is rosemary a nice name for a cat?",
    "write a poem about basil and water",
    "water?",
    "thanks!",
    "",
  ])("not about it: %s", (question) => {
    expect(speaksOf(question, herbs)).toBe(false);
  });
});
