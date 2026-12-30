/** What pages have besides their text: values, templates, days, and the links to them. */
import { open as chooseFolder } from "@tauri-apps/plugin-dialog";
import { createMemo, createRoot, createSignal } from "solid-js";
import { unwrap } from "solid-js/store";
import { session, workspace } from "../../lib/app-state";
import type {
  Arrangement,
  Choice,
  Field,
  Mention,
  Note,
  Notebook,
  PageCard,
  Props,
  PropValue,
} from "../../lib/contracts";
import { onFlush } from "../../lib/flush";
import { AppError, call } from "../../lib/ipc";
import { showToast } from "../../ui";
import { sourceId } from "../conversation";
import { cardOf, cards, cardsProject, isTemplate, loadCards, setCards, whileSaving } from "./cards";
import { citedIn, pageLink } from "./cite";
import { MAX_TITLE_CHARS } from "./limits";
import {
  createPage,
  editPage,
  flushPages,
  isSaved,
  loadedNotebook,
  loadedProject,
  loadNotebooks,
  loadPages,
  movePage,
  nameOf,
  notebooks,
  openPage,
  pages,
  saveProblem,
  setNotebooks,
  tell,
  withLatest,
} from "./pages";

/** Stands in the session for a page, when all pages of a notebook are shown together. */
export const ALL_PAGES = "all";

/** What a page is called now. Undefined when the project has no such page. */
export function titleOf(id: string): string | undefined {
  const page = pages.find((p) => p.id === id) ?? cardOf(id);
  return page && nameOf(page);
}

export const freshId = sourceId;

/* Properties ------------------------------------------------------------ */

let writing: Promise<unknown> = Promise.resolve();
// What is still in the queue goes out before Nagi closes.
onFlush(() => writing);
/** One after the other, so that of two quick changes the later one stays. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const done = writing.then(work);
  writing = done.catch(() => {});
  return done;
}

/** Shows a value, or none, and returns the one that was there. */
function showProp(id: string, fieldId: string, value: PropValue | null): PropValue | null {
  const { [fieldId]: before = null, ...rest } = unwrap(cardOf(id)?.props) ?? {};
  const props = value === null ? rest : { ...rest, [fieldId]: value };
  // The whole card, because a store would merge the values and keep one that was taken away.
  setCards(
    (c) => c.id === id,
    (c) => ({ ...c, props }),
  );
  return before;
}

async function saveProp(
  workspaceId: string,
  id: string,
  fieldId: string,
  value: PropValue | null,
): Promise<void> {
  // Seen at once. It is taken back when it cannot be kept, unless there is a newer one.
  const before = showProp(id, fieldId, value);
  try {
    await whileSaving(() =>
      inTurn(() => call("note_set_prop", { workspaceId, id, fieldId, value })),
    );
  } catch (cause) {
    const now = unwrap(cardOf(id)?.props)?.[fieldId] ?? null;
    if (now === value) showProp(id, fieldId, before);
    tell(cause, "The value could not be saved.");
    void loadCards(workspaceId);
  }
}

export async function setProp(
  card: Pick<PageCard, "id">,
  fieldId: string,
  value: PropValue | null,
): Promise<void> {
  const workspaceId = cardsProject() ?? workspace()?.id;
  if (workspaceId) await saveProp(workspaceId, card.id, fieldId, value);
}

/** Gives a page that was just made the values another one had. */
async function giveProps(made: Note, values: Props): Promise<void> {
  const all = Object.entries(values);
  if (!all.length) return;
  await loadCards(made.workspaceId);
  for (const [field, value] of all) await saveProp(made.workspaceId, made.id, field, value);
}
const propsOf = (id: string): Props => ({ ...unwrap(cardOf(id)?.props) });

export async function setFields(book: Notebook, fields: Field[]): Promise<boolean> {
  try {
    const { workspaceId, id } = book;
    const saved = await inTurn(() => call("notebook_set_fields", { workspaceId, id, fields }));
    setNotebooks((b) => b.id === id, saved);
    return true;
  } catch (cause) {
    tell(cause, "The property could not be saved.");
    return false;
  }
}

export async function arrange(book: Notebook, change: Arrangement): Promise<void> {
  const { workspaceId, id } = book;
  const arrangement = { ...unwrap(book.arrangement), ...change };
  setNotebooks((b) => b.id === id, "arrangement", arrangement);
  // Only how it looks. Next time it is as it was before.
  await inTurn(() => call("notebook_set_arrangement", { workspaceId, id, arrangement })).catch(
    () => {},
  );
}

const option = (name: string, color: Choice["color"]): Choice => ({ id: freshId(), name, color });
export const statusField = (): Field => ({
  id: freshId(),
  name: "Status",
  kind: "choice",
  options: [option("To do", "slate"), option("Doing", "amber"), option("Done", "green")],
});

/* Templates and days ---------------------------------------------------- */

export async function setTemplate(note: Note, template: boolean): Promise<void> {
  const { workspaceId, id } = note;
  try {
    await call("note_set_template", { workspaceId, id, template });
    await loadCards(workspaceId);
    const said = template
      ? "New pages of this notebook can start from it."
      : "It is an ordinary page again.";
    showToast(said);
  } catch (cause) {
    tell(cause, "The page could not be changed.");
  }
}

const two = (n: number) => String(n).padStart(2, "0");
/** The day as `2026-12-26`, where the person is. */
export const dayKey = (date = new Date()) =>
  `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
/** A day as it was written down, without a time zone moving it. */
export function dayFrom(key: string): Date | null {
  const [, y, m, d] = /^(\d{4})-(\d\d)-(\d\d)$/.exec(key) ?? [];
  const date = new Date(Number(y), Number(m) - 1, Number(d));
  // There is no 31 February.
  return y && dayKey(date) === key ? date : null;
}
export const longDay = (date = new Date()) =>
  date.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year: "numeric" });

const inPattern = (date: Date, pattern: string) =>
  pattern.replace(/YYYY|MMMM|MM|dddd|DD|D|HH|mm/g, (part) => {
    const name = (options: Intl.DateTimeFormatOptions) => date.toLocaleDateString([], options);
    const said: Record<string, string> = {
      YYYY: String(date.getFullYear()),
      MMMM: name({ month: "long" }),
      MM: two(date.getMonth() + 1),
      dddd: name({ weekday: "long" }),
      DD: two(date.getDate()),
      D: String(date.getDate()),
      HH: two(date.getHours()),
      mm: two(date.getMinutes()),
    };
    return said[part] ?? part;
  });

/** Fills in `{{date}}`, `{{time}}`, `{{title}}` and `{{date:YYYY-MM-DD}}`. */
export function filled(text: string, title: string, now = new Date()): string {
  return text.replace(/\{\{\s*(date|time|title)(?::([^}]{1,40}))?\s*\}\}/gi, (_, word, pattern) => {
    const what = String(word).toLowerCase();
    if (what === "title") return title;
    if (pattern) return inPattern(now, String(pattern).trim());
    return what === "date" ? longDay(now) : `${two(now.getHours())}:${two(now.getMinutes())}`;
  });
}

/** A page with its text as it reads now, from any notebook. */
async function pageNow(
  workspaceId: string,
  notebookId: string,
  id: string,
): Promise<Note | undefined> {
  await flushPages(id);
  const all = await call("note_list", { workspaceId, notebookId });
  const found = all.find((p) => p.id === id);
  return found && withLatest(found);
}

/** The text of a template, or nothing when it is gone. */
export const templateText = async (
  workspaceId: string,
  notebookId: string,
  id: string,
): Promise<string> => (await pageNow(workspaceId, notebookId, id))?.body ?? "";

export const templatesIn = (notebookId: string) =>
  cards.filter((c) => c.template && c.notebookId === notebookId);

/** A new page of a notebook, from a template when one is named. */
export async function newPage(
  book: Notebook,
  from: PageCard | null = null,
  title = "",
): Promise<Note> {
  const { workspaceId, id: notebookId } = book;
  const values = from ? propsOf(from.id) : {};
  const template = from && (await pageNow(workspaceId, notebookId, from.id));
  if (from && !template) {
    throw new AppError("not_found", "That template is not in this notebook any more.");
  }
  const made = await createPage({
    ...{ workspaceId, notebookId, title },
    body: filled(template?.body ?? "", title),
    sources: template ? citedIn(template.body, template.sources) : [],
  });
  await giveProps(made, values);
  return made;
}

/** A page that was just made. Its title gets the keyboard when it comes up. */
export const [freshPage, setFreshPage] = createSignal<string | null>(null);

/**
 * Makes a page and opens it. Without a notebook it goes into the one that changed last.
 * When the person has gone somewhere else meanwhile, it waits in its notebook.
 */
export async function addPage(
  notebookId: string | null,
  from: PageCard | null = null,
): Promise<boolean> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return false;
  const here = session.openNotebookId;
  try {
    const book = notebooks.find((b) => b.id === notebookId);
    const made = await (book
      ? newPage(book, from)
      : createPage({ workspaceId, notebookId, title: "" }));
    if (workspace()?.id !== workspaceId || session.openNotebookId !== here) return false;
    setFreshPage(made.id);
    openPage(made.notebookId, made.id);
    return true;
  } catch (cause) {
    tell(cause, "The page could not be made.");
    return false;
  }
}

const COPY = " (copy)";
export async function duplicatePage(note: Note): Promise<void> {
  const { workspaceId, notebookId, id } = note;
  const here = session.openNoteId;
  const values = propsOf(id);
  const template = isTemplate(id);
  try {
    const { body, sources } = withLatest(unwrap(note));
    const title = [...nameOf(note)].slice(0, MAX_TITLE_CHARS - COPY.length).join("") + COPY;
    const made = await createPage({
      ...{ workspaceId, notebookId, title, body },
      sources: sources.map((s) => ({ ...s })),
    });
    if (template) await call("note_set_template", { workspaceId, id: made.id, template });
    await giveProps(made, values);
    if (template) await loadCards(workspaceId);
    // It belongs right below the page it came from.
    const at = pages.findIndex((p) => p.id === id);
    if (at >= 0) await movePage(made, notebookId, at + 1);
    if (workspace()?.id === workspaceId && session.openNoteId === here) {
      openPage(notebookId, made.id);
    }
  } catch (cause) {
    tell(cause, "The page could not be copied.");
  }
}

/** Opens the page of today, and makes it on the first look. False when it is not on screen. */
export async function openToday(): Promise<boolean> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return false;
  try {
    // A new day starts from the template of its notebook, which has to be known.
    if (loadedProject() !== workspaceId) await loadNotebooks(workspaceId);
    if (cardsProject() !== workspaceId) await loadCards(workspaceId);
    const now = new Date();
    const title = longDay(now);
    const book = notebooks.find((b) => b.daily);
    const template = book && templatesIn(book.id)[0];
    const body = template ? await templateText(workspaceId, book.id, template.id) : "";
    const page = await call("note_daily", {
      workspaceId,
      day: dayKey(now),
      title,
      body: filled(body, title, now),
    });
    if (workspace()?.id !== workspaceId) return false;
    await loadNotebooks(workspaceId);
    // The notebook may be open, or on its way, without the page that was just made.
    const { notebookId } = page;
    if (loadedNotebook() === notebookId || session.openNotebookId === notebookId) {
      await loadPages(workspaceId, notebookId);
    }
    if (workspace()?.id !== workspaceId) return false;
    openPage(notebookId, page.id);
    return true;
  } catch (cause) {
    tell(cause, "Today's page could not be opened.");
    return false;
  }
}

/* Links ----------------------------------------------------------------- */

export const mentionsOf = (note: Pick<Note, "id" | "workspaceId">): Promise<Mention[]> =>
  call("note_mentions", { workspaceId: note.workspaceId, id: note.id }).then((all) => all ?? []);

/** Makes a link of the words with which another page names this one. */
export async function linkMention(mention: Mention, note: Note): Promise<boolean> {
  const { workspaceId } = note;
  try {
    const page = await pageNow(workspaceId, mention.notebookId, mention.noteId);
    const end = mention.at + mention.text.length;
    if (page?.body.slice(mention.at, end) !== mention.text) {
      showToast("That page has changed meanwhile. Look again.");
      return false;
    }
    // The words of the sentence stay, also when they are not quite the title.
    const link = pageLink(mention.text, note.id, mention.text !== nameOf(note));
    const body = page.body.slice(0, mention.at) + link + page.body.slice(end);
    editPage(page, { body });
    await flushPages(page.id);
    if (!isSaved(page.id)) {
      const why = saveProblem(page.id) || "The page could not be saved.";
      showToast(`The link is not saved yet. ${why}`, { error: true });
      return false;
    }
    await loadCards(workspaceId);
    return true;
  } catch (cause) {
    tell(cause, "The link could not be made.");
    return false;
  }
}

/* Folders of Markdown ----------------------------------------------------- */

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const IMPORT_TITLES = {
  obsidian: "Choose an Obsidian vault folder",
  notion: "Choose the zip that Notion exported",
  markdown: "Choose an Obsidian vault, an unpacked Notion export or any folder of Markdown",
} as const;

export async function importFolder(
  workspaceId: string,
  from: keyof typeof IMPORT_TITLES = "markdown",
): Promise<boolean> {
  const here = session.openNotebookId;
  try {
    const chosen = await chooseFolder({
      ...{ directory: from !== "notion", multiple: false, title: IMPORT_TITLES[from] },
      ...(from === "notion" && { filters: [{ name: "Export from Notion", extensions: ["zip"] }] }),
    });
    if (!chosen || Array.isArray(chosen)) return false;
    return await bringPages(workspaceId, chosen, here);
  } catch (cause) {
    return couldNotBring(cause);
  }
}

/** Takes the place of the message that it is on its way. */
function couldNotBring(cause: unknown): false {
  const why = cause instanceof AppError ? cause.message : "The pages could not be brought in.";
  showToast(why, { key: "import", error: true });
  return false;
}

async function bringPages(
  workspaceId: string,
  directory: string,
  here: string | null,
  again = false,
): Promise<boolean> {
  try {
    showToast("Bringing the pages in…", { key: "import" });
    const got = await call("note_import", { workspaceId, directory, ...(again && { again }) });
    if (got.had && !got.pages) {
      showToast(
        `${many(got.had, "page")} from there ${got.had === 1 ? "is" : "are"} here already.`,
        {
          key: "import",
          action: {
            label: "Bring a second copy",
            run: () => void bringPages(workspaceId, directory, here, true),
          },
        },
      );
      return true;
    }
    await loadNotebooks(workspaceId);
    const parts = [
      `${many(got.pages, "page")} in ${many(got.notebooks, "notebook")}`,
      got.links ? `with ${many(got.links, "link")}` : "",
    ];
    const notes = [
      got.leftOut.length ? `Not readable: ${got.leftOut.slice(0, 3).join(", ")}.` : "",
      got.files ? `${many(got.files, "picture or file")} stayed in the folder.` : "",
      got.tables ? `${many(got.tables, "table")} without pages stayed there too.` : "",
    ];
    showToast([`${parts.filter(Boolean).join(" ")}.`, ...notes].filter(Boolean).join(" "), {
      key: "import",
    });
    // Only for somebody who still waits for it.
    const stayed = workspace()?.id === workspaceId && session.openNotebookId === here;
    if (stayed && got.notebooks === 1 && got.notebookId) openPage(got.notebookId, null);
    return true;
  } catch (cause) {
    return couldNotBring(cause);
  }
}

/**
 * The pages of the open notebook that are not templates, as they are in its list. Every row asks
 * for them, so they are gathered once.
 */
export const plainPages = createRoot(() =>
  createMemo(() => pages.filter((p) => !isTemplate(p.id))),
);
/** Those that are. They have a place of their own at the end of the list. */
export const templatePages = createRoot(() =>
  createMemo(() => pages.filter((p) => isTemplate(p.id))),
);

/** Puts a page at a place among those it is listed with. The others may lie between them. */
export function placePage(note: Note, to: number): Promise<void> {
  const kind = isTemplate(note.id);
  const others = pages.filter((p) => p.id !== note.id);
  const listed = others.filter((p) => isTemplate(p.id) === kind);
  const next = listed[to];
  const last = listed.at(-1);
  if (!next && !last) return Promise.resolve();
  const at = next ? others.indexOf(next) : others.indexOf(last as Note) + 1;
  return movePage(note, note.notebookId, at);
}
