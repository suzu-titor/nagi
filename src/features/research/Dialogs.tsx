import { createResource, createSignal, createUniqueId, For, type JSX, Show } from "solid-js";
import { createStore } from "solid-js/store";
import { workspace } from "../../lib/app-state";
import type { Research, ResearchFolder, ResearchSource } from "../../lib/commands/research";
import { AppError, call } from "../../lib/ipc";
import { Button, Dialog, Icon, type IconName, Segmented } from "../../ui";
import { buildPrompt } from "../conversation/turn";
import { meetProviders, recipient } from "../notebook/asks";
import {
  Cover,
  CoverFields,
  type CoverLook,
  changedCover,
  freshCover,
  lookOf,
  MiniCover,
} from "../notebook/library";
import { count } from "../notebook/library/dates";
import { loadNotebooks, nameOf, notebooks, updateNotebook } from "../notebook/pages";
import { SiteMark } from "../shell/SiteDialog";
import { siteName } from "../shell/sites";
import { tabTitle } from "../shell/tab-title";
import { aimOf } from "./aim";
import { citedSummary, summaryRequest } from "./ask";
import { addChosen, lookInto } from "./begin";
import { addAddress, addFile, addNote, addTabs, many } from "./collect";
import {
  type AddFrom,
  adding,
  editing,
  editingSource,
  hasFiles,
  naming,
  openPages,
  setAdding,
  setEditing,
  setEditingSource,
  setNaming,
  setSummarizing,
  summarizing,
} from "./dialog-state";
import { Finder } from "./Finder";
import { NotebookSwitcher } from "./NotebookSwitcher";
import { openResearch } from "./place";
import {
  chooseAddress,
  chooseFile,
  chooseNote,
  chooseNotebook,
  chooseSaved,
  chooseTabs,
  chosenSources,
  clearQuestion,
  question,
} from "./question";
import { extentOf } from "./Reader";
import {
  all,
  attempt,
  createFolder,
  current,
  loadAll,
  renameFolder,
  saved,
  sources,
  updateResearch,
  updateSource,
} from "./state";
import { titleFrom } from "./title";

/** A dialog around one form. Enter saves, and the button says what that does. */
function FormDialog(props: {
  title: string;
  save: string;
  ready: boolean;
  size?: "small" | "medium";
  class?: string;
  onSave: () => Promise<unknown>;
  onClose: () => void;
  children: JSX.Element;
}) {
  const form = createUniqueId();
  const [busy, setBusy] = createSignal(false);
  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (!props.ready || busy()) return;
    setBusy(true);
    await props.onSave();
    setBusy(false);
  };
  return (
    <Dialog
      open
      size={props.size}
      title={props.title}
      onClose={props.onClose}
      footer={
        <>
          <Button kind="quiet" onClick={props.onClose}>
            Cancel
          </Button>
          <Button kind="primary" type="submit" form={form} disabled={!props.ready || busy()}>
            {props.save}
          </Button>
        </>
      }
    >
      <form id={form} class={props.class ?? "rs-form"} onSubmit={(e) => void submit(e)}>
        {props.children}
      </form>
    </Dialog>
  );
}

/** Title, question and cover. When `notebookId` is given, the research joins that notebook. */
function ResearchDialog(props: { research?: Research; notebookId?: string }) {
  const targetNotebookId = props.research?.notebookId ?? props.notebookId ?? null;
  const book = notebooks.find((b) => b.id === targetNotebookId);
  const before = book && lookOf(book);
  const [title, setTitle] = createSignal(props.research?.title ?? "");
  /** A question that was begun on the home goes along, with what was chosen for it. */
  const begun = () =>
    !props.research && !props.notebookId && !current() && question.text.trim() !== "";
  const [asks, setAsks] = createSignal(
    props.research?.question ?? (begun() ? question.text.trim().slice(0, 2000) : ""),
  );
  const first = before ?? freshCover(notebooks);
  const [look, setLook] = createStore<CoverLook>({ ...first });
  const close = () => setEditing(null);

  const create = async () => {
    const workspaceId = workspace()?.id;
    if (!workspaceId) return;
    const name = title().trim() || titleFrom(aimOf(asks()), question.chosen);
    const { color, symbol, texture, picture } = changedCover(name, look);
    const made = await call("research_create", {
      ...{ workspaceId, title: name, question: asks().trim() },
      ...{ color, symbol, texture },
      ...(props.notebookId ? { notebookId: props.notebookId } : {}),
    });
    if (!props.notebookId && picture && made.notebookId) {
      // The research is there now, so its picture alone must not make this fail.
      await attempt("The picture could not be saved.", () =>
        call("notebook_set_picture", { workspaceId, id: made.notebookId ?? "", data: picture }),
      );
    }
    const takes = !current() && !props.notebookId && chosenSources().length > 0;
    if (!current() && !props.notebookId) {
      await addChosen(made);
      clearQuestion();
    }
    await Promise.all([loadAll(), loadNotebooks(workspaceId)]);
    close();
    await openResearch(made.id);
    // A question with nothing collected yet is Nagi's to look up.
    if (made.question && !takes) {
      const chose =
        Boolean(props.notebookId) ||
        look.color !== first.color ||
        look.symbol !== first.symbol ||
        !!picture;
      void lookInto(made, chose);
    }
  };
  const change = async (research: Research) => {
    const name = title().trim();
    await updateResearch(research, { title: name, question: asks().trim() });
    // Its notebook goes by the same name until someone gives it another.
    if (book) {
      const called = book.title === research.title ? name : book.title;
      await updateNotebook(book, changedCover(called, look, before));
    }
    close();
  };
  const save = () => {
    const { research } = props;
    return research
      ? attempt("The research could not be changed.", () => change(research))
      : attempt("The research could not be started.", create);
  };
  return (
    <FormDialog
      title={props.research ? "Edit research" : "New research"}
      save={props.research ? "Save changes" : "Start research"}
      ready={title().trim() !== "" || (!props.research && asks().trim() !== "")}
      size="medium"
      class="nb-form"
      onSave={save}
      onClose={close}
    >
      <div class="nb-form-book" aria-hidden="true">
        <Cover title={title()} {...look} pages={book?.pages ?? 0} />
      </div>
      <div class="nb-form-fields">
        <label class="nb-form-title">
          Title
          <input
            class="ui-field"
            type="text"
            autofocus
            autocomplete="off"
            maxLength={120}
            placeholder={
              props.research ? "Name what you are looking into" : "Leave it empty and Nagi names it"
            }
            value={title()}
            onInput={(e) => setTitle(e.currentTarget.value)}
          />
        </label>
        <label class="nb-form-title">
          Question
          <textarea
            class="ui-field"
            rows={2}
            maxLength={2000}
            aria-describedby={props.research ? undefined : "rs-asks"}
            placeholder="What do you want to find out?"
            value={asks()}
            onInput={(e) => setAsks(e.currentTarget.value)}
          />
        </label>
        <Show when={!props.research && (current() || !question.chosen.length)}>
          <p id="rs-asks" class="rs-hint">
            Nagi searches the web for this and writes the research. Leave it empty to collect by
            yourself.
          </p>
        </Show>
        <Show when={!props.notebookId}>
          <Show
            when={!props.research || book}
            fallback={
              <p class="rs-hint">Its notebook was deleted. Open the research for a new one.</p>
            }
          >
            <CoverFields look={look} set={setLook} />
          </Show>
        </Show>
      </div>
    </FormDialog>
  );
}

function SourceDialog(props: { source: ResearchSource }) {
  const [title, setTitle] = createSignal(props.source.title);
  const [tags, setTags] = createSignal(props.source.tags.join(", "));
  const close = () => setEditingSource(null);
  const known = () => {
    const mine = split(tags());
    return [...new Set(sources.flatMap((s) => s.tags))]
      .filter((t) => !mine.includes(t))
      .slice(0, 12);
  };
  const save = async () => {
    const done = await attempt("The source could not be changed.", async () => {
      await updateSource(props.source, { title: title().trim(), tags: split(tags()) });
      return true;
    });
    if (done) close();
  };
  return (
    <FormDialog
      title="Title and tags"
      save="Save changes"
      ready={title().trim() !== ""}
      onSave={save}
      onClose={close}
    >
      <label>
        Title
        <input
          class="ui-field"
          type="text"
          autofocus
          maxLength={500}
          value={title()}
          onInput={(e) => setTitle(e.currentTarget.value)}
        />
      </label>
      <label>
        Tags, with commas between them
        <input
          class="ui-field"
          type="text"
          autocomplete="off"
          value={tags()}
          onInput={(e) => setTags(e.currentTarget.value)}
        />
      </label>
      <Show when={known().length > 0}>
        <fieldset class="rs-tags" aria-label="Tags in this research">
          <For each={known()}>
            {(tag) => (
              <button type="button" onClick={() => setTags([...split(tags()), tag].join(", "))}>
                {tag}
              </button>
            )}
          </For>
        </fieldset>
      </Show>
    </FormDialog>
  );
}
const split = (tags: string) => [
  ...new Set(
    tags
      .split(",")
      .map((t) => t.trim().slice(0, 40))
      .filter(Boolean),
  ),
];

function FolderDialog(props: {
  folder: ResearchFolder | null;
  made?: (folder: ResearchFolder) => void;
}) {
  const [name, setName] = createSignal(props.folder?.name ?? "");
  const close = () => setNaming(null);
  const save = async () => {
    const done = await attempt("The folder could not be saved.", async () => {
      if (props.folder) await renameFolder(props.folder.id, name());
      else {
        const made = await createFolder(name().trim());
        props.made?.(made);
      }
      return true;
    });
    if (done) close();
  };
  return (
    <FormDialog
      title={props.folder ? "Rename folder" : "New folder"}
      save={props.folder ? "Rename" : "Create folder"}
      ready={name().trim() !== ""}
      onSave={save}
      onClose={close}
    >
      <label>
        Name
        <input
          class="ui-field"
          type="text"
          autofocus
          autocomplete="off"
          maxLength={200}
          value={name()}
          onInput={(e) => setName(e.currentTarget.value)}
        />
      </label>
    </FormDialog>
  );
}

/* Adding sources ------------------------------------------------------- */

const close = () => setAdding(null);
const why = (cause: unknown, fallback: string) =>
  cause instanceof AppError ? cause.message : fallback;

/** Into the research that is open or, on the home, beside the question being written. */
const into = () =>
  current()
    ? { address: addAddress, tabs: addTabs, file: addFile, note: addNote }
    : { address: chooseAddress, tabs: chooseTabs, file: chooseFile, note: chooseNote };

function FromAddress() {
  const [url, setUrl] = createSignal("");
  const [problem, setProblem] = createSignal("");
  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (await into().address(url())) close();
    else setProblem("Enter a web address, such as example.org/article.");
  };
  return (
    <form class="rs-address" onSubmit={(e) => void submit(e)}>
      <input
        class="ui-field"
        type="text"
        inputmode="url"
        autofocus
        autocomplete="off"
        spellcheck={false}
        aria-label="Web address"
        aria-invalid={problem() !== ""}
        placeholder="Paste or type an address"
        value={url()}
        onInput={(e) => {
          setUrl(e.currentTarget.value);
          setProblem("");
        }}
      />
      <Button kind="primary" type="submit" disabled={!url().trim()}>
        Add
      </Button>
      <p role={problem() ? "alert" : undefined}>
        {problem() ||
          (current()
            ? "The page opens, and Nagi keeps its text once it has loaded."
            : "The page opens in a tab behind this, and Nagi takes its text once it has loaded.")}
      </p>
    </form>
  );
}

function FromTabs() {
  const [ticked, setTicked] = createSignal<string[]>([]);
  const toggle = (id: string) =>
    setTicked((now) => (now.includes(id) ? now.filter((t) => t !== id) : [...now, id]));
  const add = () => {
    const ids = openPages().flatMap((t) => (ticked().includes(t.id) ? [t.id] : []));
    close();
    void into().tabs(ids);
  };
  return (
    <>
      <ul class="rs-pick">
        <For each={openPages()} fallback={<li class="rs-hint">No page is open in a tab.</li>}>
          {(tab) => (
            <li>
              <label>
                <input
                  type="checkbox"
                  checked={ticked().includes(tab.id)}
                  onChange={() => toggle(tab.id)}
                />
                <SiteMark url={tab.url} title={tab.title} />
                <span>{tabTitle(tab)}</span>
                <small>{siteName(tab.url)}</small>
              </label>
            </li>
          )}
        </For>
      </ul>
      <div class="rs-pick-end">
        <Button kind="primary" disabled={!ticked().length} onClick={add}>
          {ticked().length ? `Add ${many(ticked().length, "page")}` : "Add pages"}
        </Button>
      </div>
    </>
  );
}

/** One row of the list of files or notebook pages. */
function Pick(props: { icon: IconName; name: string; detail?: string; onPick: () => void }) {
  return (
    <li>
      <button type="button" onClick={() => props.onPick()}>
        <Icon name={props.icon} size={15} />
        <span>{props.name}</span>
        <Show when={props.detail}>
          <small>{props.detail}</small>
        </Show>
      </button>
    </li>
  );
}

function FromFiles() {
  const [folder, setFolder] = createSignal("");
  const [entries] = createResource(
    () => ({ path: folder(), workspaceId: workspace()?.id ?? "" }),
    (at) => call("file_list", at),
  );
  const up = () => folder().split("/").slice(0, -1).join("/");
  const pick = async (path: string) => {
    const done = into().file(path);
    // On the home, what went wrong is said beside the question.
    if (!current()) close();
    if (await done) close();
  };
  return (
    <>
      <p class="rs-where">{folder() ? folder().split("/").join(" / ") : workspace()?.name}</p>
      <Show
        when={!entries.error}
        fallback={
          <p class="rs-problem" role="alert">
            {why(entries.error, "The files could not be listed.")}
          </p>
        }
      >
        <ul class="rs-pick" aria-label="Files">
          <Show when={folder()}>
            <Pick icon="back" name="Up one folder" onPick={() => setFolder(up())} />
          </Show>
          <For
            each={entries.latest}
            fallback={<li class="rs-hint">{entries.loading ? "" : "This folder is empty."}</li>}
          >
            {(entry) => (
              <Pick
                icon={entry.kind === "directory" ? "folder" : "file"}
                name={entry.name}
                onPick={() =>
                  entry.kind === "directory" ? setFolder(entry.path) : void pick(entry.path)
                }
              />
            )}
          </For>
        </ul>
      </Show>
    </>
  );
}

function FromNotes() {
  const [notes] = createResource(
    () => workspace()?.id,
    (workspaceId) => call("note_list", { workspaceId, notebookId: null }),
  );
  const [query, setQuery] = createSignal("");
  const found = () => {
    const words = query().trim().toLowerCase();
    const all = notes.error ? [] : (notes() ?? []);
    return all.filter((n) => `${n.title}\n${n.body}`.toLowerCase().includes(words));
  };
  const book = (id: string) => notebooks.find((b) => b.id === id)?.title;
  /** Whole notebooks, for a question that is not in a research yet. */
  const books = () => {
    const words = query().trim().toLowerCase();
    const filled = current() ? [] : notebooks.filter((b) => b.pages > 0);
    return filled.filter((b) => nameOf(b).toLowerCase().includes(words));
  };
  return (
    <>
      <input
        class="ui-field"
        type="text"
        autofocus
        aria-label="Find a page"
        placeholder={current() ? "Find a page" : "Find a notebook or a page"}
        value={query()}
        onInput={(e) => setQuery(e.currentTarget.value)}
      />
      <ul class="rs-pick" aria-label="Notebook pages">
        <For each={books()}>
          {(b) => (
            <li>
              <button
                type="button"
                onClick={() => {
                  close();
                  void chooseNotebook({ ...b });
                }}
              >
                <MiniCover notebook={b} width={16} />
                <span>{nameOf(b)}</span>
                <small>{`The whole notebook, ${count(b.pages)}`}</small>
              </button>
            </li>
          )}
        </For>
        <For
          each={found()}
          fallback={
            <li class="rs-hint">
              {notes.error
                ? "The pages could not be listed."
                : notes.loading
                  ? ""
                  : query()
                    ? "No page has these words."
                    : "There are no notebook pages yet."}
            </li>
          }
        >
          {(note) => (
            <Pick
              icon="notebook"
              name={note.title.trim() || "Untitled"}
              detail={book(note.notebookId)}
              onPick={async () => {
                const done = into().note({ ...note });
                if (!current()) close();
                if (await done) close();
              }}
            />
          )}
        </For>
      </ul>
    </>
  );
}

/** What other researches kept, for a new question. */
function FromSaved() {
  const [query, setQuery] = createSignal("");
  const found = () => {
    const words = query().trim().toLowerCase();
    return saved.filter((s) => s.characters > 0 && s.title.toLowerCase().includes(words));
  };
  return (
    <>
      <input
        class="ui-field"
        type="text"
        autofocus
        aria-label="Find a source"
        placeholder="Find a source"
        value={query()}
        onInput={(e) => setQuery(e.currentTarget.value)}
      />
      <ul class="rs-pick" aria-label="Saved sources">
        <For
          each={found()}
          fallback={
            <li class="rs-hint">
              {query() ? "No source has this name." : "No research has kept a source yet."}
            </li>
          }
        >
          {(source) => (
            <Pick
              icon={source.url ? "browse" : source.path ? "file" : "notebook"}
              name={source.title}
              detail={all.find((r) => r.id === source.researchId)?.title}
              onPick={() => {
                close();
                void chooseSaved(source);
              }}
            />
          )}
        </For>
      </ul>
    </>
  );
}

function AddDialog(props: { from: AddFrom }) {
  const ways = () => [
    { value: "address" as const, label: "Address" },
    { value: "tabs" as const, label: "Open tabs" },
    ...(hasFiles() ? [{ value: "file" as const, label: "Project file" }] : []),
    { value: "note" as const, label: current() ? "Notebook page" : "Notebooks" },
    ...(current() ? [] : [{ value: "saved" as const, label: "Saved sources" }]),
  ];
  return (
    <Dialog
      open
      size="medium"
      title={current() ? "Add a source" : "Add to your question"}
      onClose={close}
    >
      <div class="rs-add">
        <Segmented
          label="Add from"
          value={props.from}
          options={ways()}
          onChange={(from) => setAdding(from)}
        />
        <Show when={props.from === "address"}>
          <FromAddress />
        </Show>
        <Show when={props.from === "tabs"}>
          <FromTabs />
        </Show>
        <Show when={props.from === "file"}>
          <FromFiles />
        </Show>
        <Show when={props.from === "note"}>
          <FromNotes />
        </Show>
        <Show when={props.from === "saved"}>
          <FromSaved />
        </Show>
      </div>
    </Dialog>
  );
}

/** What a summary would send, and to whom. Each source can still be left out. */
function SummaryDialog(props: { sources: ResearchSource[] }) {
  meetProviders();
  const [left, setLeft] = createSignal<ReadonlySet<string>>(new Set());
  const going = () => props.sources.filter((s) => s.characters > 0 && !left().has(s.id));
  const [request] = createResource(going, summaryRequest);
  const ready = () => (request.loading || request.error ? undefined : request());
  const toggle = (id: string) => {
    const next = new Set(left());
    if (!next.delete(id)) next.add(id);
    setLeft(next);
  };
  const close = () => setSummarizing(null);
  const send = async () => {
    const now = ready();
    if (now && (await citedSummary(now))) close();
  };
  return (
    <FormDialog
      title="Write a cited summary"
      save="Ask for the summary"
      size="medium"
      ready={!!ready()?.attachments.length}
      onSave={send}
      onClose={close}
    >
      <p>
        These texts go to {recipient() ?? "your assistant"}. The summary waits in the notebook until
        you insert it.
      </p>
      <ul class="rs-pick" aria-label="Goes along">
        <For each={props.sources}>
          {(source) => (
            <li>
              <label>
                <input
                  type="checkbox"
                  disabled={!source.characters}
                  checked={source.characters > 0 && !left().has(source.id)}
                  onChange={() => toggle(source.id)}
                />
                <span>{source.title}</span>
                <small>{extentOf(source) || "No kept text"}</small>
              </label>
            </li>
          )}
        </For>
      </ul>
      <Show when={request.error}>
        <p class="rs-problem" role="alert">
          The kept texts could not be loaded.
        </p>
      </Show>
      <Show when={ready()}>
        {(now) => (
          <>
            <Show when={now().aside}>
              <p role="status">{now().aside}</p>
            </Show>
            <Show when={now().attachments.length > 0}>
              <details class="rs-exact">
                <summary>Show exactly what will be sent</summary>
                <p>Nagi's fixed instructions for answering go before this.</p>
                <pre>{buildPrompt(now().text, now().attachments)}</pre>
              </details>
            </Show>
          </>
        )}
      </Show>
    </FormDialog>
  );
}

export function Dialogs() {
  return (
    <>
      <Show when={editing()} keyed>
        {(what) =>
          what === "new" ? (
            <ResearchDialog />
          ) : "notebookId" in what && !("id" in what) ? (
            <ResearchDialog notebookId={what.notebookId} />
          ) : (
            <ResearchDialog research={{ ...what }} />
          )
        }
      </Show>
      <Show when={editingSource()} keyed>
        {(source) => <SourceDialog source={{ ...source }} />}
      </Show>
      <Show when={naming()} keyed>
        {(what) => <FolderDialog {...what} />}
      </Show>
      <Show when={summarizing()} keyed>
        {(list) => <SummaryDialog sources={list.map((s) => ({ ...s }))} />}
      </Show>
      <Finder />
      <NotebookSwitcher />
      <Show when={adding()}>{(from) => <AddDialog from={from()} />}</Show>
    </>
  );
}
