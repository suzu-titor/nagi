import { createEffect, createMemo, createSignal, createUniqueId, For, on, Show } from "solid-js";
import { createStore, unwrap } from "solid-js/store";
import { session } from "../../lib/app-state";
import type { ContextAttachment } from "../../lib/contracts";
import { AppError } from "../../lib/ipc";
import { isAway, isMain } from "../../lib/windows";
import { Button, Dialog, Icon, IconButton, showToast } from "../../ui";
import { extent, kindOf, missing } from "../conversation/ContextList";
import { exactText } from "../conversation/exact";
import { builder, projects } from "../conversation/handing";
import { chosenProvider, emptyDraft } from "../conversation/state";
import { isSource, nextTurn } from "../conversation/turn";
import { firstLine } from "../conversation/words";
import { SiteMark } from "../shell/SiteDialog";
import { getReady, newBuild } from "../t3";
import { promptFor } from "./build";
import { type Looking, looking, putAside, setLooking, takeUp } from "./looking";
import { besideResearch, labeled, pageMeant, planPrompt } from "./plan";
import { isNotReady, showAssistant, wholeOf } from "./service";
import type { Chosen } from "./start";
import "./handoff.css";

const RESEARCH_FIRST = "Find out what is needed to build this well: ";
const count = (n: number) => `${n.toLocaleString()} characters`;

/** One thing that goes along: its name, and its words to read. Notes can be rewritten. */
function Item(props: {
  item: ContextAttachment;
  out: boolean;
  onOut: (out: boolean) => void;
  onEdit: (content: string) => void;
}) {
  const [open, setOpen] = createSignal(false);
  const id = createUniqueId();
  const own = () => (props.item.kind === "note" ? props.item : null);
  const size = () => {
    const part = extent(props.item);
    return `${part ? `${part}, ` : ""}${count(exactText(props.item).length)}`;
  };
  return (
    <li data-out={props.out ? "" : undefined}>
      <div class="ho-item">
        <button
          type="button"
          aria-expanded={open()}
          aria-controls={id}
          disabled={props.out}
          onClick={() => setOpen(!open())}
        >
          <Show
            when={isSource(props.item) && props.item}
            fallback={<Icon name={own() ? "notebook" : "file"} size={16} />}
          >
            {(page) => <SiteMark url={page().source.url} title={page().title} />}
          </Show>
          <span class="ho-title" dir="auto">
            {props.item.title}
          </span>
          <small>{props.out ? "left out" : size()}</small>
        </button>
        <Show
          when={props.out}
          fallback={
            <IconButton
              icon="close"
              size={14}
              label={`Leave out ${props.item.title}`}
              onClick={() => {
                setOpen(false);
                props.onOut(true);
              }}
            />
          }
        >
          <Button kind="quiet" onClick={() => props.onOut(false)}>
            Put back
          </Button>
        </Show>
      </div>
      <Show when={open() && !props.out}>
        <div class="ho-words" id={id}>
          <p>
            {kindOf(props.item)}. {missing(props.item)}
          </p>
          <Show when={own()} fallback={<pre>{exactText(props.item)}</pre>}>
            {(note) => (
              <textarea
                class="ui-field"
                rows={9}
                aria-label={`The words of ${note().title}`}
                value={note().content}
                onInput={(e) => props.onEdit(e.currentTarget.value)}
              />
            )}
          </Show>
        </div>
      </Show>
    </li>
  );
}

/** The item without its store. Of a note the words are looked at, because they can change. */
const asIs = (item: ContextAttachment): ContextAttachment =>
  item.kind === "note" ? { ...unwrap(item), content: item.content } : unwrap(item);

function Sheet(props: { from: Looking }) {
  const building = props.from.kind === "build";
  const parallel = props.from.parallel;
  if (building || parallel) getReady();
  const [items, setItems] = createStore(
    structuredClone(props.from.items.map((i) => unwrap(i))).map((item) => ({ item, out: false })),
  );
  const [text, setText] = createSignal(props.from.text);
  /** A research goes on to a build, or a build begins with a research. */
  const [both, setBoth] = createSignal(props.from.next !== null);
  const originalBuild = parallel?.text ?? props.from.next ?? "Build what this research is about.";
  const [next, setNext] = createSignal(originalBuild);
  const [written, setWritten] = createSignal<Chosen>();
  const [waiting, setWaiting] = createSignal(!!props.from.writing);
  let own = false;
  let ownBuild = false;
  void props.from.writing?.().then((made) => {
    setWritten(made);
    if (!own) setText(made.text);
    if (!ownBuild) setNext(made.parallel?.text ?? made.next ?? originalBuild);
    setWaiting(false);
  });
  const [into, setInto] = createSignal(props.from.into);
  const [name, setName] = createSignal(props.from.name);
  const [busy, setBusy] = createSignal(false);
  const [problem, setProblem] = createSignal<string | null>(null);
  /** The problem is an assistant that has to be set up in Build first. */
  const [unready, setUnready] = createSignal(false);
  const form = createUniqueId();

  const chosen = (): Chosen => {
    const first = building && both();
    const words = text().trim();
    const made = written();
    const title = made?.text === words ? made?.title : undefined;
    const buildTitle =
      (made?.parallel?.text ?? made?.next) === next().trim()
        ? (made?.parallel?.title ?? made?.nextTitle)
        : undefined;
    return {
      kind: building && !first ? "build" : "research",
      text: first ? `${RESEARCH_FIRST}${words}` : words,
      original: props.from.inConversation ? props.from.text : undefined,
      title,
      ...(parallel
        ? {
            parallel: {
              ...parallel,
              text: next().trim(),
              original: originalBuild,
              title: buildTitle,
            },
          }
        : {}),
      ...(both() && !building ? { nextTitle: buildTitle, nextOriginal: originalBuild } : {}),
      topic: words === props.from.text ? props.from.topic : firstLine(words, 80),
      items: items.filter((i) => !i.out).map((i) => asIs(i.item)),
      next: building ? (first ? words : null) : both() ? next().trim() : null,
      into: into(),
      name: name().trim(),
    };
  };
  const builds = () => building || !!parallel || both();
  const place = () => projects().find((p) => p.id === into());
  const preview = ({ kind, text: words, items: attachments }: Chosen) => {
    const page = labeled(attachments, pageMeant(words, attachments));
    const asks =
      kind === "build"
        ? promptFor(words, attachments.length > 0, page) + (parallel ? `\n\n${besideResearch}` : "")
        : planPrompt(words, false, page);
    return nextTurn([], {
      ...{ ...emptyDraft(), attachments, text: asks },
      ...(kind === "build" ? { mode: "build" as const, withReading: true } : {}),
    });
  };
  const turn = createMemo(() => preview(chosen()));
  const second = createMemo(() =>
    parallel ? preview({ ...chosen(), kind: "build", text: next().trim() }) : null,
  );
  const exact = () => {
    const { kind, text: words, items: along } = chosen();
    if (parallel)
      return [turn().prompt, newBuild() ? wholeOf(next(), along, true) : second()?.prompt].join(
        "\n\n",
      );
    return kind === "build" && newBuild() ? wholeOf(words, along) : turn().prompt;
  };
  const why = () => {
    if (second()?.problem) return second()?.problem;
    if (turn().problem) return turn().problem;
    if (builds() && place()?.trusted === false) {
      return `Building can run code from ${place()?.name}. Open that project and trust it first, or build in a new one.`;
    }
    return null;
  };
  const ready = () =>
    !waiting() &&
    text().trim() !== "" &&
    (building || (!both() && !parallel) || next().trim() !== "") &&
    (!builds() || into() !== null || name().trim() !== "") &&
    !why() &&
    !busy();
  const who = () => {
    const asks = chosenProvider()?.name;
    const makes = builder()?.name;
    if (parallel && asks !== makes) return `Research goes to ${asks} and the build to ${makes}`;
    if (!builds()) return asks && `Goes to ${asks}`;
    if (building && !both()) return makes && `Goes to ${makes}`;
    return asks === makes ? asks && `Goes to ${asks}` : `Goes to ${asks}, then to ${makes}`;
  };

  const start = async (e: SubmitEvent) => {
    e.preventDefault();
    if (!ready()) return;
    setBusy(true);
    setProblem(null);
    setUnready(false);
    const now = structuredClone(chosen());
    try {
      await props.from.start(now);
      if (looking() === props.from) setLooking(null);
    } catch (cause) {
      if (!(cause instanceof AppError)) console.error(cause);
      if (looking() !== props.from) {
        showToast(
          cause instanceof AppError ? cause.message : "The build could not start. Try again.",
          { error: true },
        );
        return;
      }
      // The project it made is there, so the next try goes on in it.
      setInto(now.into);
      setUnready(isNotReady(cause));
      setProblem(
        cause instanceof AppError ? cause.message : "That could not be started. Try again.",
      );
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={!(busy() && building && !both() && props.from.inConversation && isMain() && newBuild())}
      size="medium"
      title={
        parallel ? "Start a build and a research" : building ? "Start a build" : "Start a research"
      }
      onClose={() => setLooking(null)}
      footer={
        <>
          <Show when={who()}>{(name) => <small class="ho-who">{name()}</small>}</Show>
          <Button kind="quiet" onClick={() => setLooking(null)}>
            Cancel
          </Button>
          <Button kind="primary" type="submit" form={form} disabled={!ready()}>
            {busy()
              ? "Starting…"
              : parallel
                ? "Start both"
                : building && !both()
                  ? "Start building"
                  : "Start research"}
          </Button>
        </>
      }
    >
      <form id={form} class="ho-sheet" onSubmit={(e) => void start(e)}>
        <Show when={waiting()}>
          <small role="status">Writing the prompt</small>
        </Show>
        <label class="ho-ask">
          {building ? "What to build" : "What to find out"}
          <textarea
            class="ui-field"
            rows={3}
            autofocus
            value={text()}
            onInput={(e) => {
              own = true;
              setText(e.currentTarget.value);
            }}
          />
        </label>
        <Show when={text() !== props.from.text}>
          <Button
            kind="quiet"
            onClick={() => {
              own = true;
              setText(props.from.text);
            }}
          >
            Use my words
          </Button>
        </Show>
        <Show when={!parallel}>
          <label class="ho-both">
            <input
              type="checkbox"
              checked={both()}
              onChange={(e) => setBoth(e.currentTarget.checked)}
            />
            {building ? "Look things up on the web first" : "Build from it when it is written"}
          </label>
        </Show>
        <Show when={parallel || (!building && both())}>
          <label class="ho-ask">
            What to build
            <textarea
              class="ui-field"
              rows={2}
              value={next()}
              onInput={(e) => {
                ownBuild = true;
                setNext(e.currentTarget.value);
              }}
            />
          </label>
          <Show when={next() !== originalBuild}>
            <Button
              kind="quiet"
              onClick={() => {
                ownBuild = true;
                setNext(originalBuild);
              }}
            >
              Use my words for the build
            </Button>
          </Show>
        </Show>
        <Show when={builds()}>
          <div class="ho-place">
            <label for={`${form}-place`}>Build in</label>
            {/* A menu of Nagi's own would lie outside the dialog, where nothing can be reached. */}
            <select
              id={`${form}-place`}
              class="ui-select"
              onChange={(e) => setInto(e.currentTarget.value || null)}
            >
              <option value="" selected={into() === null}>
                A new project
              </option>
              <For each={projects()}>
                {(p) => (
                  <option value={p.id} selected={into() === p.id}>
                    {p.name}
                  </option>
                )}
              </For>
            </select>
            <Show when={!place()}>
              <input
                class="ui-field"
                type="text"
                maxLength={60}
                autocomplete="off"
                aria-label="Name of the new project"
                value={name()}
                onInput={(e) => setName(e.currentTarget.value)}
              />
            </Show>
          </div>
        </Show>
        <section aria-label="Goes along">
          <h3>Goes along</h3>
          <Show
            when={items.length > 0}
            fallback={<p class="ho-none">Only your words. Nothing else was chosen.</p>}
          >
            <ul class="ho-items">
              <For each={items}>
                {(entry, at) => (
                  <Item
                    item={entry.item}
                    out={entry.out}
                    onOut={(out) => setItems(at(), "out", out)}
                    onEdit={(content) =>
                      setItems(at(), "item", (item) => ({ ...item, content }) as ContextAttachment)
                    }
                  />
                )}
              </For>
            </ul>
          </Show>
        </section>
        <details class="ho-exact">
          <summary>
            <Icon name="right" size={12} />
            Show exactly what will be sent
          </summary>
          <pre>{exact()}</pre>
        </details>
        <Show when={problem() ?? why()}>
          {(said) => (
            <p class="ho-problem" role="alert">
              {said()}
              <Show when={unready() && builder()}>
                {(who) => (
                  <Button
                    onClick={() => {
                      // A message is back in its box behind this. Anything else is only here.
                      if (props.from.inConversation) setLooking(null);
                      else if (!isAway("build"))
                        putAside({
                          ...props.from,
                          ...structuredClone(chosen()),
                          writing: undefined,
                        });
                      void showAssistant(who().id);
                    }}
                  >
                    Open in Build
                  </Button>
                )}
              </Show>
            </p>
          )}
        </Show>
      </form>
    </Dialog>
  );
}

/** What a research or a build starts from, to read and to change before it does. */
export function HandoffSheet() {
  // Back from signing in to an assistant in Build, what was being looked over is there again.
  createEffect(
    on(
      () => session.layout,
      (now, before) => {
        if (before === "build" && now !== "build") takeUp();
      },
      { defer: true },
    ),
  );
  return (
    <Show when={looking()} keyed>
      {(from) => <Sheet from={from} />}
    </Show>
  );
}
