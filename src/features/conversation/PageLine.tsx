import { For, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import { AI, chosenSite, type SiteAccess, siteOf } from "../../lib/prefs/ai";
import { IconButton, type MenuItem, openMenu } from "../../ui";
import { SiteMark } from "../shell/SiteDialog";
import { handing } from "./handing";
import type { PageBeside, Source } from "./page";
import { isPdf, NEARLY_EMPTY, setAccess } from "./read";
import { draft, turn } from "./state";
import { contextKey } from "./turn";

/** Pages that draw their content, such as maps, come with a few stray words. */
const BARELY = 120;
const count = new Intl.NumberFormat("en");

function size(item: Source, which = ""): string {
  const text = item.blocks.map((b) => b.text).join(" ");
  const words = text.split(/\s+/).filter(Boolean).length;
  // Some languages put no spaces between their words.
  return text.length > words * 25
    ? `${count.format(text.length)} ${which}characters`
    : `${count.format(words)} ${which}${words === 1 ? "word" : "words"}`;
}
/** How much of a page goes along, such as "Whole page, 9,200 words". */
function extent(item: Source): string {
  if (item.kind === "selection") return size(item, "selected ");
  if (item.omitted.truncated) return `First part, ${size(item)}`;
  return `Whole ${isPdf(item.source.url) ? "PDF" : "page"}, ${size(item)}`;
}

/** What is on the page but not in what was read, when that is likely to matter. */
function lacks(item: Source): string | null {
  const { frames, scans, transcript, truncated } = item.omitted;
  if (truncated) return "The page is longer than Nagi can read. Select a later part to use that.";
  if (transcript === "closed") {
    return "What is said in the video is not included. Open the transcript on the page to add it.";
  }
  if (transcript) return "What is said in the video is not included. The page has no transcript.";
  if (scans) {
    return `${scans === 1 ? "1 of its pages is a picture" : `${scans} of its pages are pictures`} without text.`;
  }
  const length = item.blocks.reduce((n, b) => n + b.text.length, 0);
  if (item.kind !== "page") return null;
  if (frames > 0 && length < NEARLY_EMPTY) {
    return "Most of this page is in a frame that Nagi can't read.";
  }
  return length < BARELY ? "There is hardly any text on this page that Nagi can read." : null;
}

/**
 * One quiet line above the message box: which page a question would be about, and
 * whether it goes along. When it can't, the same line says why and what can be done.
 */
export function PageLine(props: {
  page: PageBeside;
  /** Its exact text is shown below. */
  open: boolean;
  onOpen: () => void;
  onPaste: () => void;
  /** Sends the message as it is, without the page. */
  onSend: () => void;
  /** Puts the keyboard back in the message box, as what had it may be gone. */
  onDone: () => void;
}) {
  const press = (work: () => unknown) => () => {
    work();
    props.onDone();
  };
  const page = () => props.page;
  const site = () => siteOf(page().here()?.url ?? "");
  const goes = () => (page().state() === "goes" ? page().item() : null);
  const again = () => {
    const item = goes();
    return !!item && turn().carried.includes(item);
  };

  const said = (): string => {
    switch (page().state()) {
      case "goes": {
        const item = page().item() as Source;
        return again() ? `Sent before, ${size(item)}` : extent(item);
      }
      case "reading":
        return page().here() ? "Reading…" : "";
      case "every":
        return "Added to every question";
      case "off":
        return page().here()?.warning ? "Safety warning, not read" : "Nagi does not read this site";
      case "left":
        return "Left out of this message";
      case "will":
        if (handing()) return "Not part of this";
        if (draft().text.trim()) {
          return `Not part of this ${draft().mode === "build" ? "message" : "question"}`;
        }
        return draft().mode === "build"
          ? "Added when your message is about it"
          : "Added when you ask about it";
      default:
        return "";
    }
  };

  const allow = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const name = site();
    if (!name) return;
    const ai = settings()?.ai ?? AI;
    const url = page().here()?.url ?? "";
    // A choice for the whole domain is changed where it was made.
    const chosen = chosenSite(ai, url);
    const at = chosen ?? name;
    const choice = (label: string, access: SiteAccess): MenuItem => ({
      label,
      checked: page().access() === access,
      onSelect: () => void setAccess(at, access),
    });
    openMenu(
      e.currentTarget,
      `Pages on ${at}`,
      [
        { heading: `Pages on ${at}` },
        choice("Add when I ask about them", "ask"),
        choice("Add to every question", "always"),
        choice("Never read them", "never"),
        ...(chosen
          ? [
              "separator" as const,
              { label: "Same as other sites", onSelect: () => void setAccess(at, null) },
            ]
          : []),
      ],
      "end",
    );
  };

  return (
    <Show when={page().here() || page().trouble()}>
      <fieldset class="cv-page" data-state={page().state()} aria-label="Page beside this message">
        <Show when={page().here()}>
          {(here) => (
            <div class="cv-page-head">
              <SiteMark url={here().url} title={here().title} icon={here().icon} />
              <Show when={goes()} fallback={<span class="cv-page-name">{here().title}</span>}>
                <button
                  type="button"
                  class="cv-page-name"
                  aria-expanded={props.open}
                  title="Show the exact text"
                  onClick={() => props.onOpen()}
                >
                  {here().title}
                </button>
              </Show>
              <span class="cv-page-said" role="status">
                {page().trouble() ? "" : said()}
              </span>
              <Show
                when={
                  page().state() === "left" || (page().state() === "will" && draft().text.trim())
                }
              >
                <button type="button" class="cv-link" onClick={press(() => page().putBack())}>
                  Add it
                </button>
              </Show>
              <Show when={page().couldBeWhole()}>
                <button type="button" class="cv-link" onClick={press(() => page().useWhole())}>
                  Use the whole page
                </button>
              </Show>
              <span class="cv-page-ends">
                <Show when={site()}>
                  <IconButton
                    icon="down"
                    size={12}
                    label={`What Nagi may read on ${site()}`}
                    aria-haspopup="menu"
                    onClick={allow}
                  />
                </Show>
                <Show when={goes() || page().state() === "reading" || page().trouble()}>
                  <IconButton
                    icon="close"
                    size={12}
                    label={`Leave out ${here().title}`}
                    onClick={press(() => page().leaveOut())}
                  />
                </Show>
              </span>
            </div>
          )}
        </Show>
        <Show when={page().trouble()}>
          {(why) => (
            <p role="alert">
              <span>{why().text}</span>
              <For each={why().actions}>
                {(action) => (
                  <button type="button" class="cv-link" onClick={press(() => action.run())}>
                    {action.label}
                  </button>
                )}
              </For>
              <Show when={why().paste}>
                <button type="button" class="cv-link" onClick={() => props.onPaste()}>
                  Paste text instead
                </button>
              </Show>
              <Show when={page().asked()}>
                <button type="button" class="cv-link" onClick={() => props.onSend()}>
                  Send without it
                </button>
              </Show>
            </p>
          )}
        </Show>
        <Show when={goes() && lacks(goes() as Source)}>{(what) => <p>{what()}</p>}</Show>
      </fieldset>
    </Show>
  );
}

/** The key of what the line shows, so that it is not listed a second time. */
export const lineKey = (page: PageBeside): string | null => {
  const item = page.state() === "goes" ? page.item() : null;
  return item && contextKey(item);
};
