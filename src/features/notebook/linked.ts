/** What pages have besides their text: values, templates, days, and the links to them. */
import { open as chooseFolder } from "@tauri-apps/plugin-dialog";
import { unwrap } from "solid-js/store";
import { workspace } from "../../lib/app-state";
import type {
  Arrangement,
  Choice,
  Field,
  Mention,
  Note,
  Notebook,
  PageCard,
  PropValue,
} from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { showToast } from "../../ui";
import { sourceId } from "../conversation";
import { cards, isTemplate, loadCards, setCards } from "./cards";
import { pageLink } from "./cite";
import {
  createPage,
  editPage,
  flushPages,
  loadNotebooks,
  loadPages,
  nameOf,
  notebooks,
  openPage,
  pages,
  setNotebooks,
  tell,
  withLatest,
} from "./pages";

/** Stands in the session for a page, when all pages of a notebook are shown together. */
export const ALL_PAGES = "all";

/** What a page is called now. Undefined when the project has no such page. */
export function titleOf(id: string): string | undefined {
  const page = pages.find((p) => p.id === id) ?? cards.find((c) => c.id === id);
  return page && nameOf(page);
}

export const freshId = sourceId;

/* Properties ------------------------------------------------------------ */

export async function setProp(
  card: Pick<PageCard, "id">,
  fieldId: string,
  value: PropValue | null,
): Promise<void> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return;
  const before = unwrap(cards.find((c) => c.id === card.id)?.props) ?? {};
  const { [fieldId]: _, ...rest } = before;
  const show = (props: PageCard["props"]) =>
    setCards(
      (c) => c.id === card.id,
      (c) => ({ ...c, props }),
    );
  // Seen at once. The place it came from takes it back when it cannot be kept.
  show(value === null ? rest : { ...rest, [fieldId]: value });
  try {
    await call("note_set_prop", { workspaceId, id: card.id, fieldId, value });
  } catch (cause) {
    show(before);
    tell(cause, "The value could not be saved.");
  }
}

export async function setFields(book: Notebook, fields: Field[]): Promise<boolean> {
  try {
    const { workspaceId, id } = book;
    const saved = await call("notebook_set_fields", { workspaceId, id, fields });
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
  await call("notebook_set_arrangement", { workspaceId, id, arrangement }).catch(() => {});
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
  return y ? new Date(Number(y), Number(m) - 1, Number(d)) : null;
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

/** The text of a template, or nothing when it is gone. */
export async function templateText(
  workspaceId: string,
  notebookId: string,
  id: string,
): Promise<string> {
  await flushPages(id);
  const all = await call("note_list", { workspaceId, notebookId });
  const found = all.find((p) => p.id === id);
  return found ? withLatest(found).body : "";
}

export const templatesIn = (notebookId: string) =>
  cards.filter((c) => c.template && c.notebookId === notebookId);

/** A new page of a notebook, from a template when one is named. */
export async function newPage(
  book: Notebook,
  from: PageCard | null = null,
  title = "",
): Promise<Note> {
  const { workspaceId, id: notebookId } = book;
  const text = from ? await templateText(workspaceId, notebookId, from.id) : "";
  const made = await createPage({ workspaceId, notebookId, title, body: filled(text, title) });
  if (!from) return made;
  await loadCards(workspaceId);
  for (const [field, value] of Object.entries(unwrap(from.props))) {
    await setProp(made, field, value);
  }
  return made;
}

export async function duplicatePage(note: Note): Promise<void> {
  const { workspaceId, notebookId } = note;
  try {
    const { body, sources } = withLatest(unwrap(note));
    const made = await createPage({
      workspaceId,
      notebookId,
      title: `${nameOf(note)} (copy)`,
      body,
      sources: sources.map((s) => ({ ...s })),
    });
    const values = unwrap(cards.find((c) => c.id === note.id)?.props) ?? {};
    await loadCards(workspaceId);
    for (const [field, value] of Object.entries(values)) await setProp(made, field, value);
    openPage(notebookId, made.id);
  } catch (cause) {
    tell(cause, "The page could not be copied.");
  }
}

/** Opens the page of today, and makes it on the first look. */
export async function openToday(): Promise<void> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return;
  try {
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
    if (workspace()?.id !== workspaceId) return;
    await loadNotebooks(workspaceId);
    // The notebook may be open without the page that was just made.
    if (pages.length && pages[0]?.notebookId === page.notebookId) {
      await loadPages(workspaceId, page.notebookId);
    }
    openPage(page.notebookId, page.id);
  } catch (cause) {
    tell(cause, "Today's page could not be opened.");
  }
}

/* Links ----------------------------------------------------------------- */

export const mentionsOf = (note: Pick<Note, "id" | "workspaceId">): Promise<Mention[]> =>
  call("note_mentions", { workspaceId: note.workspaceId, id: note.id }).then((all) => all ?? []);

/** Makes a link of the words with which another page names this one. */
export async function linkMention(mention: Mention, note: Note): Promise<boolean> {
  const { workspaceId } = note;
  try {
    await flushPages(mention.noteId);
    const all = await call("note_list", { workspaceId, notebookId: mention.notebookId });
    const found = all.find((p) => p.id === mention.noteId);
    const page = found && withLatest(found);
    const end = mention.at + mention.text.length;
    if (page?.body.slice(mention.at, end) !== mention.text) {
      showToast("That page has changed meanwhile. Look again.");
      return false;
    }
    const link = pageLink(mention.text, note.id);
    const body = page.body.slice(0, mention.at) + link + page.body.slice(end);
    editPage(page, { body });
    await flushPages(page.id);
    await loadCards(workspaceId);
    return true;
  } catch (cause) {
    tell(cause, "The link could not be made.");
    return false;
  }
}

/* Folders of Markdown ----------------------------------------------------- */

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export async function importFolder(workspaceId: string): Promise<void> {
  try {
    const directory = await chooseFolder({
      directory: true,
      multiple: false,
      title: "Choose an Obsidian vault, an unpacked Notion export or any folder of Markdown",
    });
    if (!directory || Array.isArray(directory)) return;
    showToast("Bringing the pages in…", { key: "import" });
    const got = await call("note_import", { workspaceId, directory });
    await loadNotebooks(workspaceId);
    const parts = [
      `${many(got.pages, "page")} in ${many(got.notebooks, "notebook")}`,
      got.links ? `with ${many(got.links, "link")}` : "",
    ];
    const notes = [
      got.leftOut.length ? `Not readable: ${got.leftOut.slice(0, 3).join(", ")}.` : "",
      got.files ? `${many(got.files, "picture or file")} stayed in the folder.` : "",
    ];
    showToast([`${parts.filter(Boolean).join(" ")}.`, ...notes].filter(Boolean).join(" "), {
      key: "import",
    });
    if (got.notebooks === 1 && got.notebookId) openPage(got.notebookId, null);
  } catch (cause) {
    tell(cause, "The folder could not be brought in.");
  }
}

/** The pages of a notebook that are not templates, as they are in its list. */
export const plainPages = () => pages.filter((p) => !isTemplate(p.id));
