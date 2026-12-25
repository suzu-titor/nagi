import { createSignal, For, Show } from "solid-js";
import { session, setSession } from "../../lib/app-state";
import type { Research, ResearchSource } from "../../lib/commands/research";
import type { Notebook } from "../../lib/contracts";
import { Button, Icon, IconButton, openMenu } from "../../ui";
import { Cover, MiniCover, NotebookCover } from "../notebook/library";
import { count, day } from "../notebook/library/dates";
import { loadedProject, nameOf, notebooks, openPage } from "../notebook/pages";
import { showPanel } from "../shell/view";
import { many } from "./collect";
import { setEditing } from "./dialog-state";
import { progress } from "./Overview";
import { openResearch } from "./place";
import { originOf } from "./Reader";
import { researchMenu } from "./research-menu";
import { all, listed, saved } from "./state";

const FEW = 6;

const bookOf = (r: Research): Notebook | undefined => notebooks.find((b) => b.id === r.notebookId);

/** The research that was open last, lying open: what it asks, and where the reading stopped. */
function OpenBook(props: { research: Research }) {
  const r = () => props.research;
  const last = () => r().lastRead;
  const more = () => saved.filter((s) => s.researchId === r().id && !s.read).slice(0, 3);
  const open = () => void openResearch(r().id);
  return (
    <section class="rs-desk" aria-label={`Open on the desk: ${r().title}`}>
      <div class="rs-spread">
        <div class="rs-leaf">
          <h2>
            <button type="button" dir="auto" onClick={open}>
              {r().title}
            </button>
          </h2>
          <Show when={r().question}>
            <p class="rs-question">{r().question}</p>
          </Show>
          <div class="rs-leaf-end">
            <span>{progress(r())}</span>
            <IconButton
              icon="more"
              label={`More for ${r().title}`}
              aria-haspopup="menu"
              onClick={(e) => openMenu(e.currentTarget, r().title, researchMenu({ ...r() }), "end")}
            />
          </div>
        </div>
        <div class="rs-leaf">
          <Show
            when={last()}
            fallback={
              <>
                <h3>{r().sources ? "Not read yet" : "Still blank"}</h3>
                <p class="rs-hint">
                  {r().sources
                    ? "Everything you collected is waiting."
                    : "Open it and collect the first source."}
                </p>
              </>
            }
          >
            {(source) => (
              <>
                <h3>You were reading</h3>
                <button
                  type="button"
                  class="rs-resume"
                  dir="auto"
                  onClick={() =>
                    void openResearch(r().id, { view: "reader", sourceId: source().id })
                  }
                >
                  {source().title}
                </button>
              </>
            )}
          </Show>
          <Show when={more().length > 0}>
            <h3>Next</h3>
            <ul>
              <For each={more()}>
                {(s) => (
                  <li>
                    <button
                      type="button"
                      dir="auto"
                      onClick={() => void openResearch(r().id, { view: "reader", sourceId: s.id })}
                    >
                      {s.title}
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <div class="rs-leaf-end">
            <Button onClick={open}>Open</Button>
          </div>
        </div>
      </div>
      <Show when={bookOf(r())}>
        {(b) => (
          <button
            type="button"
            class="rs-cover"
            aria-label={`Open the notebook ${nameOf(b())}`}
            onClick={() => openNotebook(b().id)}
          >
            <NotebookCover book={b()} />
          </button>
        )}
      </Show>
    </section>
  );
}

function openNotebook(id: string): void {
  if (session.openNotebookId !== id) openPage(id, null);
  setSession("notebookFull", true);
  showPanel("notebook");
}

/** A research standing on the shelf as its notebook. */
function OnShelf(props: { research: Research }) {
  const r = () => props.research;
  return (
    <li>
      <button
        type="button"
        class="rs-standing"
        aria-label={`${r().title}. ${progress(r())}`}
        onClick={() => void openResearch(r().id)}
        onContextMenu={(e) => openMenu(e, r().title, researchMenu({ ...r() }))}
      >
        <Show
          when={bookOf(r())}
          fallback={
            <span class="rs-bare" dir="auto">
              {r().title}
            </span>
          }
        >
          {(b) => <NotebookCover book={{ ...b(), title: r().title }} />}
        </Show>
      </button>
      <div class="rs-under">
        <span>{r().sources ? many(r().sources, "source") : "No sources yet"}</span>
        <IconButton
          icon="more"
          size={14}
          label={`More for ${r().title}`}
          aria-haspopup="menu"
          onClick={(e) => openMenu(e.currentTarget, r().title, researchMenu({ ...r() }), "end")}
        />
      </div>
    </li>
  );
}

function SavedSource(props: { source: ResearchSource }) {
  const s = () => props.source;
  const within = () => all.find((r) => r.id === s().researchId)?.title;
  return (
    <li>
      <button
        type="button"
        onClick={() => void openResearch(s().researchId, { view: "reader", sourceId: s().id })}
      >
        <Icon name={s().url ? "browse" : s().path ? "file" : "notebook"} size={15} />
        <span dir="auto">{s().title}</span>
        <small title={originOf(s())}>{within()}</small>
      </button>
    </li>
  );
}

/** The home of Research: a desk with the work that is under way. */
export function Home() {
  const [everything, setEverything] = createSignal(false);
  const [archive, setArchive] = createSignal(false);
  const active = () => all.filter((r) => !r.archived);
  const first = () => active().find((r) => r.status === "ongoing");
  const others = () => active().filter((r) => r !== first());
  const archived = () => all.filter((r) => r.archived);
  const ongoing = () => others().filter((r) => r.status === "ongoing");
  const finished = () => others().filter((r) => r.status === "done");
  const sources = () => (everything() ? saved : saved.slice(0, FEW));
  const books = () => [...notebooks].sort((a, b) => b.updatedAt - a.updatedAt);

  return (
    <Show when={listed() && loadedProject() === listed()}>
      <div class="rs-scroll">
        <Show
          when={all.length > 0}
          fallback={
            <div class="rs-home" data-empty="">
              {/* As one research will look: its words, and the book that waits for a title. */}
              <section class="rs-lead" aria-label="Start here">
                <div>
                  <h1>What do you want to find out?</h1>
                  <p class="rs-question">
                    Start with a question. Pages, files and notes you collect stay with it.
                  </p>
                  <div class="rs-do">
                    <Button kind="primary" onClick={() => setEditing("new")}>
                      Start research
                    </Button>
                  </div>
                </div>
                <span class="rs-cover" aria-hidden="true">
                  <Cover title="" color="teal" symbol="leaf" />
                </span>
              </section>
              <Books books={books()} />
            </div>
          }
        >
          <div class="rs-home">
            <header class="rs-top">
              <h1>Research</h1>
              <Button kind="primary" icon="plus" onClick={() => setEditing("new")}>
                New research
              </Button>
            </header>
            <Show when={first()}>{(r) => <OpenBook research={r()} />}</Show>
            <Show when={others().length > 0}>
              <div class="rs-shelves">
                <Shelf title="Also ongoing" list={ongoing()} />
                <Shelf title="Done" list={finished()} />
              </div>
            </Show>
            <div class="rs-halves">
              <Show when={saved.length > 0}>
                <section class="rs-part" aria-labelledby="rs-saved">
                  <h2 id="rs-saved">
                    Saved sources
                    <Show when={saved.length > FEW}>
                      <button type="button" onClick={() => setEverything((v) => !v)}>
                        {everything() ? "Show fewer" : `Show ${saved.length}`}
                      </button>
                    </Show>
                  </h2>
                  <ul class="rs-documents">
                    <For each={sources()}>{(s) => <SavedSource source={s} />}</For>
                  </ul>
                </section>
              </Show>
              <Books books={books()} />
            </div>
            <Show when={archived().length > 0}>
              <section class="rs-part">
                <h2>
                  <button
                    type="button"
                    class="rs-fold"
                    aria-expanded={archive()}
                    onClick={() => setArchive((v) => !v)}
                  >
                    <Icon name={archive() ? "down" : "right"} size={12} />
                    Archive
                  </button>
                </h2>
                <Show when={archive()}>
                  <ul class="rs-shelf">
                    <For each={archived()}>{(r) => <OnShelf research={r} />}</For>
                  </ul>
                </Show>
              </section>
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  );
}

function Shelf(props: { title: string; list: Research[] }) {
  return (
    <Show when={props.list.length > 0}>
      <section class="rs-part" aria-label={props.title}>
        <h2>{props.title}</h2>
        <ul class="rs-shelf">
          <For each={props.list}>{(r) => <OnShelf research={r} />}</For>
        </ul>
      </section>
    </Show>
  );
}

function Books(props: { books: Notebook[] }) {
  const [everything, setEverything] = createSignal(false);
  const shown = () => (everything() ? props.books : props.books.slice(0, FEW));
  return (
    <Show when={props.books.length > 0}>
      <section class="rs-part" aria-labelledby="rs-books">
        <h2 id="rs-books">
          Notebooks
          <Show when={props.books.length > FEW}>
            <button type="button" onClick={() => setEverything((v) => !v)}>
              {everything() ? "Show fewer" : `Show ${props.books.length}`}
            </button>
          </Show>
        </h2>
        <ul class="rs-documents">
          <For each={shown()}>
            {(book) => (
              <li>
                <button type="button" onClick={() => openNotebook(book.id)}>
                  <MiniCover notebook={book} width={16} />
                  <span>{nameOf(book)}</span>
                  <small>
                    {count(book.pages)},{" "}
                    {day(book.updatedAt).replace(/^(To|Yester)/, (w) => w.toLowerCase())}
                  </small>
                </button>
              </li>
            )}
          </For>
        </ul>
      </section>
    </Show>
  );
}
