import { createSignal, For, Show } from "solid-js";
import type { Research, ResearchSource } from "../../lib/commands/research";
import type { Notebook } from "../../lib/contracts";
import { Button, Icon, IconButton, openMenu } from "../../ui";
import { NotebookCover } from "../notebook/library";
import { nameOf, notebooks } from "../notebook/pages";
import { many } from "./collect";
import { progress } from "./Overview";
import { openResearch } from "./place";
import { originOf } from "./Reader";
import { onRow, openNotebook } from "./Recent";
import { researchMenu } from "./research-menu";
import { all, saved } from "./state";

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
            <button type="button" onClick={open}>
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
                <h3>{r().sources ? "Collected sources" : "Still blank"}</h3>
                <p class="rs-hint">
                  {r().sources
                    ? "Open it to view the collected sources."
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
      <Show when={!onRow(r().notebookId ?? "") && bookOf(r())}>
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

/** A research standing on the shelf as its notebook. */
export function OnShelf(props: { research: Research }) {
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
        <Show when={bookOf(r())} fallback={<span class="rs-bare">{r().title}</span>}>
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

export function SavedSource(props: { source: ResearchSource }) {
  const s = () => props.source;
  const within = () => all.find((r) => r.id === s().researchId)?.title;
  return (
    <li>
      <button
        type="button"
        onClick={() => void openResearch(s().researchId, { view: "reader", sourceId: s().id })}
      >
        <Icon name={s().url ? "browse" : s().path ? "file" : "notebook"} size={15} />
        <span>{s().title}</span>
        <small title={originOf(s())}>{within()}</small>
      </button>
    </li>
  );
}

/** The work that is under way, and what is finished, kept and put away. */
export function Desk() {
  const [everything, setEverything] = createSignal(false);
  const [archive, setArchive] = createSignal(false);
  const active = () => all.filter((r) => !r.archived);
  const first = () => active().find((r) => r.status === "ongoing");
  const others = () => active().filter((r) => r !== first());
  const archived = () => all.filter((r) => r.archived);
  const ongoing = () => others().filter((r) => r.status === "ongoing");
  const finished = () => others().filter((r) => r.status === "done");
  const sources = () => (everything() ? saved : saved.slice(0, FEW));
  return (
    <>
      <Show when={first()}>{(r) => <OpenBook research={r()} />}</Show>
      <Show when={others().length > 0}>
        <div class="rs-shelves">
          <Shelf title="Also ongoing" list={ongoing()} />
          <Shelf title="Done" list={finished()} />
        </div>
      </Show>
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
    </>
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
