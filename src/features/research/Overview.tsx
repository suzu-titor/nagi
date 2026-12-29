import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { session, workspace } from "../../lib/app-state";
import type { Research, ResearchSource } from "../../lib/commands/research";
import { call } from "../../lib/ipc";
import { Button, Icon, IconButton, openMenu } from "../../ui";
import { InquiryPart } from "../handoff/HandoffCard";
import { unclearThis } from "../handoff/plan";
import { handoffs, lastFor } from "../handoff/state";
import { NotebookCover } from "../notebook/library";
import {
  createPage,
  loadedNotebook,
  loadPages,
  nameOf,
  notebooks,
  openPage,
  pages,
} from "../notebook/pages";
import { atWork } from "../shell/at-work";
import { openPanels, showPanel } from "../shell/view";
import { isBrowsing } from "../shell/workspaces";
import { askAcross, turnIntoTask } from "./ask";
import { lookInto } from "./begin";
import { many } from "./collect";
import { addMenu, setAdding, setEditing, setSummarizing } from "./dialog-state";
import { HighlightRow } from "./HighlightList";
import { Paper } from "./Paper";
import { openSource, showList } from "./place";
import { researchMenu } from "./research-menu";
import { attempt, chosen, highlights, sources } from "./state";

/** The source to go on with: the one read last, or else the first that was not read. */
export function nextToRead(list: readonly ResearchSource[]): ResearchSource | undefined {
  const last = [...list].sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0))[0];
  return last?.openedAt ? last : (list.find((s) => !s.read) ?? list[0]);
}

/** How far a research is, as a sentence. Never sounds like unfinished homework while Nagi works. */
export function progress(
  r: Pick<Research, "status" | "sources" | "unread" | "highlights">,
  working = false,
) {
  if (working) {
    return r.sources ? `${many(r.sources, "source")} collected so far` : "Looking things up…";
  }
  if (!r.sources) return r.status === "done" ? "Done" : "Nothing collected yet";
  const read = r.sources - r.unread;
  const every = many(r.sources, "source");
  const said =
    read === 0
      ? `${every} collected`
      : read === r.sources
        ? r.sources === 1
          ? "1 source, read"
          : `All ${every} read`
        : `${read} of ${every} read`;
  return r.highlights ? `${said}, ${many(r.highlights, "highlight")}` : said;
}

/** The start of one research: the question, what to go on with, and what came of it so far. */
export function Overview(props: { research: Research }) {
  const r = () => props.research;
  const book = () => notebooks.find((b) => b.id === r().notebookId);
  // The notebook pane does this too, but it may be closed.
  createEffect(
    on(
      () => book()?.id,
      (id) => {
        if (id && loadedNotebook() !== id) void loadPages(r().workspaceId, id).catch(() => {});
      },
    ),
  );
  // Whoever sees how the look-up went need not be told again in the corner of the window.
  createEffect(() => {
    const threadId = lastFor(r().id)?.state === "working" ? null : lastFor(r().id)?.threadId;
    if (session.layout !== "research" || !threadId) return;
    if (!atWork().some((t) => t.id === threadId && t.unread)) return;
    void call("thread_mark", { threadId, mark: "seen" }).catch(() => {});
  });
  /** What was written last about the question. It is read here, so the list leaves it out. */
  const paper = createMemo(() => {
    if (loadedNotebook() !== r().notebookId) return undefined;
    const ids = handoffs.flatMap((h) => (h.researchId === r().id && h.detail.noteId) || []);
    return pages.findLast((p) => p.id === ids.findLast((id) => pages.some((n) => n.id === id)));
  });
  const working = () => lastFor(r().id)?.state === "working";
  const documents = () => (loadedNotebook() === r().notebookId ? pages : []);
  /** Its notebook lies open in the panel, so the cover here would say it again. */
  const openBeside = () =>
    openPanels().includes("notebook") && session.openNotebookId === r().notebookId;
  const next = () => nextToRead(sources);
  /** The ticked ones, or all of them. */
  const meant = () => (chosen().length ? chosen() : [...sources]);
  const scope = () => (chosen().length ? `${chosen().length} chosen` : "all sources");
  const readable = () => meant().some((s) => s.characters > 0);
  const latest = () => [...highlights].sort((a, b) => b.createdAt - a.createdAt).slice(0, 4);

  const openDocument = (id: string) => {
    openPage(r().notebookId, id);
    showPanel("notebook");
  };
  const write = () =>
    attempt("The page could not be made.", async () => {
      const { workspaceId, notebookId } = r();
      if (notebookId) openDocument((await createPage({ workspaceId, notebookId, title: "" })).id);
    });
  const [looking, setLooking] = createSignal(false);
  const look = async () => {
    setLooking(true);
    await lookInto(r()).finally(() => setLooking(false));
  };
  const build = () => void attempt("Couldn't start a build", () => turnIntoTask(meant(), paper()));
  /** The words as the person wrote them, from the hand-off when there is one. */
  const asked = () => (lastFor(r().id)?.text || r().question).trim();
  const about = () => {
    const kept = lastFor(r().id)?.detail.about;
    if (kept) return kept;
    const first = sources[0];
    return first?.url ? { title: first.title, url: first.url } : null;
  };

  return (
    <section class="rs-scroll" aria-label="Overview">
      <div class="rs-overview">
        <header class="rs-lead">
          <div>
            <h1>{r().title}</h1>
            <Show
              when={asked()}
              fallback={
                <button type="button" class="rs-ask" onClick={() => setEditing({ ...r() })}>
                  Write down the question
                </button>
              }
            >
              {/* A research begun from its question is named after it. Once is enough. */}
              <Show when={asked() !== r().title}>
                <p class="rs-question">{asked()}</p>
              </Show>
              <Show when={unclearThis(asked()) && about()}>
                {(page) => <p class="rs-about">{page().title}</p>}
              </Show>
            </Show>
            {/* While Nagi searches and reads, InquiryPart below reports live progress. */}
            <Show when={!working()}>
              <p class="rs-state">
                <Show when={r().status === "done"}>
                  <Icon name="check" size={14} /> Done.{" "}
                </Show>
                <Show when={r().archived}>Archived. </Show>
                {progress({ ...r(), sources: sources.length }, false)}
              </p>
            </Show>
            <div class="rs-do">
              <Show when={!working() && next()}>
                {(source) => (
                  <Button
                    kind={paper() ? "plain" : "primary"}
                    onClick={() => openSource(source().id)}
                  >
                    {paper()
                      ? "Read the sources"
                      : source().openedAt
                        ? "Continue reading"
                        : "Open sources"}
                  </Button>
                )}
              </Show>
              <Button
                icon="plus"
                aria-haspopup="menu"
                onClick={(e) => openMenu(e.currentTarget, "Add a source", addMenu())}
              >
                Add a source
              </Button>
              <IconButton
                icon="more"
                label="More for this research"
                aria-haspopup="menu"
                onClick={(e) =>
                  openMenu(e.currentTarget, "This research", researchMenu({ ...r() }), "end")
                }
              />
            </div>
          </div>
          <Show when={!openBeside() && book()}>
            {(b) => (
              <button
                type="button"
                class="rs-cover"
                aria-label={`Open the notebook ${nameOf(b())}`}
                onClick={() => {
                  openPage(b().id, null);
                  showPanel("notebook");
                }}
              >
                <NotebookCover book={b()} />
              </button>
            )}
          </Show>
        </header>

        <Show when={working() && lastFor(r().id)}>
          {(item) => <InquiryPart item={item()} onOpen={(id) => openSource(id)} />}
        </Show>
        <Show when={paper()}>
          {(note) => <Paper note={note()} onEdit={() => openDocument(note().id)} />}
        </Show>
        <Show when={!working() && lastFor(r().id)}>
          {(item) => <InquiryPart item={item()} onOpen={(id) => openSource(id)} />}
        </Show>

        <Show
          when={sources.length > 0}
          fallback={
            <Show when={lastFor(r().id)?.state !== "working"}>
              <div class="rs-first">
                <h2>Let Nagi look into it</h2>
                <p>
                  It searches the web, reads what it finds and writes it up with sources. Or collect
                  by yourself: the text is kept as you found it, even when the page changes.
                </p>
                <div class="rs-do">
                  <Button
                    kind="primary"
                    icon="research"
                    disabled={looking()}
                    onClick={() => void look()}
                  >
                    Start the research
                  </Button>
                  <Button icon="search" onClick={() => setAdding("address")}>
                    Paste an address
                  </Button>
                  <Button icon="rail" onClick={() => setAdding("tabs")}>
                    Choose open tabs
                  </Button>
                </div>
              </div>
            </Show>
          }
        >
          <section class="rs-part" aria-labelledby="rs-work">
            <h2 id="rs-work">Work with {scope()}</h2>
            <ul class="rs-work">
              <li>
                <button
                  type="button"
                  disabled={!readable()}
                  onClick={() => void askAcross(meant())}
                >
                  <Icon name="agent" />
                  <span>
                    <strong>Ask a question</strong>
                    The answer points to the passages it is from
                  </span>
                </button>
              </li>
              <li>
                <button
                  type="button"
                  disabled={!readable() || !book()}
                  onClick={() => setSummarizing(meant())}
                >
                  <Icon name="notebook" />
                  <span>
                    <strong>Write a cited summary</strong>
                    You see what goes along first, and decide what is kept
                  </span>
                </button>
              </li>
              <li>
                <button type="button" onClick={build}>
                  <Icon name="build" />
                  <span>
                    <strong>Turn into a Build task</strong>
                    {isBrowsing(workspace())
                      ? "A brief with the highlights and sources, in a project you choose"
                      : "A brief with the highlights and sources, ready to change before you send it"}
                  </span>
                </button>
              </li>
            </ul>
          </section>
          <div class="rs-halves">
            <section class="rs-part" aria-labelledby="rs-latest">
              <h2 id="rs-latest">
                Highlights
                <Show when={highlights.length > latest().length}>
                  <button type="button" onClick={() => showList("highlights")}>
                    Show all {highlights.length}
                  </button>
                </Show>
              </h2>
              <ul class="rs-quotes">
                <For
                  each={latest()}
                  fallback={
                    <li class="rs-hint">
                      Select words in a source and choose a colour. They collect here.
                    </li>
                  }
                >
                  {(h) => <HighlightRow highlight={h} />}
                </For>
              </ul>
            </section>
            <section class="rs-part" aria-labelledby="rs-documents">
              <h2 id="rs-documents">
                Pages
                <button type="button" disabled={!book()} onClick={() => void write()}>
                  New page
                </button>
              </h2>
              <ul class="rs-documents">
                <For
                  each={documents()}
                  fallback={
                    <li class="rs-hint">Pages you write in this research's notebook are here.</li>
                  }
                >
                  {(page) => (
                    <li>
                      <button type="button" onClick={() => openDocument(page.id)}>
                        <Icon name="file" size={15} />
                        <span>{nameOf(page)}</span>
                        <small>
                          {page.sources.length ? many(page.sources.length, "source") : ""}
                        </small>
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </section>
          </div>
        </Show>
      </div>
    </section>
  );
}
