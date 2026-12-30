import { createSignal, For, Match, Show, Switch } from "solid-js";
import { workspaces } from "../../lib/app-state";
import type { FoundPage, Handoff } from "../../lib/commands/handoffs";
import { AppError } from "../../lib/ipc";
import { Button, showToast } from "../../ui";
import { Glyph } from "../conversation/Helpers";
import { shell } from "../conversation/page";
import { Reply } from "../conversation/Reply";
import { SiteMark } from "../shell/SiteDialog";
import { siteName } from "../shell/sites";
import { listThreads, openPageOf } from "../t3";
import { stopWriting } from "./prompts";
import { many, saying, startingBuild } from "./words";
import { writtenIn } from "./written";
import "./handoff.css";

const glyph = (h: Handoff) => {
  if (h.state === "working") return h.detail.needs === "answer" ? "waiting" : "running";
  return ({ done: "done", failed: "failed", stopped: "cancelled" } as const)[h.state];
};

const tell = (cause: unknown) =>
  showToast(cause instanceof AppError ? cause.message : "That didn't work. Try again.", {
    error: true,
  });
const stop = (h: Handoff) =>
  h.kind === "build"
    ? import("./build").then((b) => b.stopBuild(h.id))
    : import("./inquiry").then((i) => i.stopInquiry(h.id));
const again = (h: Handoff) => import("./inquiry").then((i) => i.resumeInquiry(h.id));
/** The sheet, with what was written and its sources to build from. */
const build = async (h: Handoff) => {
  const [{ reportOf }, { buildFrom }] = await Promise.all([import("./inquiry"), import("./start")]);
  const report = await reportOf(h);
  if (!report) throw new AppError("not_found", "What was written is not there any more.");
  buildFrom([report], h.fromThreadId);
};
const further = (h: Handoff) => import("./inquiry").then((i) => i.lookFurther(h));

/** A page it found: a mark while it waits to be read, its title once it is kept. */
function Page(props: { page: FoundPage; onOpen?: (page: FoundPage) => void }) {
  const said = () => {
    const { state, why, url } = props.page;
    if (state === "failed") return `${siteName(url)} ${why ?? "could not be read"}`;
    return state === "reading" ? `Reading ${siteName(url)}…` : siteName(url);
  };
  const inside = () => (
    <>
      <SiteMark url={props.page.url} title={props.page.title} />
      <span class="ho-title" dir="auto">
        {props.page.title}
      </span>
      <small>{said()}</small>
    </>
  );
  return (
    <li data-state={props.page.state}>
      <Show
        when={props.page.state === "kept" && props.page.sourceId && props.onOpen}
        fallback={<span class="ho-page">{inside()}</span>}
      >
        <button type="button" class="ho-page" onClick={() => props.onOpen?.(props.page)}>
          {inside()}
        </button>
      </Show>
    </li>
  );
}

/** The searches and pages of a research, as they come in. */
export function Trail(props: { item: Handoff; onOpen?: (page: FoundPage) => void }) {
  const detail = () => props.item.detail;
  const shown = () => detail().pages.filter((p) => p.state !== "waiting");
  return (
    <>
      <Show when={detail().searches.length > 0}>
        <ul
          class="ho-searches"
          aria-label={`Searches${detail().engine ? ` on ${detail().engine}` : ""}`}
        >
          <For each={detail().searches}>
            {(s) => (
              <li data-found={s.found === null ? undefined : ""}>
                <q>{s.words}</q>
                <small>
                  {s.found === null ? "" : s.found === 0 ? "nothing" : many(s.found, "result")}
                </small>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={shown().length > 0}>
        <ul class="ho-pages" aria-label="Pages">
          <For each={shown()}>{(page) => <Page page={page} onOpen={props.onOpen} />}</For>
        </ul>
      </Show>
    </>
  );
}

export function Actions(props: { item: Handoff; inPlace?: boolean }) {
  const h = () => props.item;
  const [busy, setBusy] = createSignal(false);
  const run = (work: Promise<unknown>) => {
    setBusy(true);
    void work.catch(tell).finally(() => setBusy(false));
  };
  /** What a build made to look at, once there is something. */
  const made = () => {
    if (h().state !== "done") return null;
    const thread = listThreads().find((t) => t.id === h().detail.serviceId);
    return thread?.page ? { id: thread.id, page: thread.page } : null;
  };
  return (
    <div class="ho-do">
      <Show when={made()}>
        {(at) => (
          <Button
            icon="preview"
            disabled={busy()}
            onClick={() => run(openPageOf(at().id, at().page))}
          >
            Open page
          </Button>
        )}
      </Show>
      <Show when={!props.inPlace}>
        <Button icon={h().kind} onClick={() => shell().openHandoff(h())}>
          {h().kind === "build" ? "Open in Build" : "Open in Research"}
        </Button>
      </Show>
      <Switch>
        <Match when={h().state === "working"}>
          <Button kind="quiet" onClick={() => void stop(h()).catch(tell)}>
            Stop
          </Button>
        </Match>
        <Match when={h().kind === "research" && h().state === "done"}>
          <Show when={!h().detail.next?.startedId}>
            <Button icon="build" disabled={busy()} onClick={() => run(build(h()))}>
              Build from this
            </Button>
          </Show>
          <Button
            kind={props.inPlace ? "plain" : "quiet"}
            disabled={busy()}
            onClick={() => run(further(h()))}
          >
            Look further
          </Button>
        </Match>
        <Match when={h().kind === "research"}>
          <Button
            kind={props.inPlace ? "plain" : "quiet"}
            onClick={() => void again(h()).catch(tell)}
          >
            {h().state === "failed" ? "Try again" : "Go on"}
          </Button>
        </Match>
      </Switch>
    </div>
  );
}

/** In the conversation it was asked for in: what was asked, and how far it is. */
export function HandoffCard(props: { item: Handoff; onOpenUrl: (url: string) => void }) {
  const h = () => props.item;
  const nameOf = (id: string) => workspaces().find((w) => w.id === id)?.name;
  const project = () => {
    if (h().kind !== "build") return false;
    const name = nameOf(h().workspaceId);
    // Don't repeat the title as ", in <name>" when the card is already named after the project.
    if (!name || name.trim().toLowerCase() === h().detail.title.trim().toLowerCase()) return false;
    return name;
  };
  /** What it goes on to by itself. */
  const next = () => {
    const after = h().detail.next;
    return after && h().state === "working" ? (nameOf(after.workspaceId) ?? "its project") : null;
  };
  return (
    <article class="cv-run ho-run">
      <div class="cv-mine">
        <p>{h().detail.original ?? h().text}</p>
      </div>
      <section
        class="ho-card"
        data-state={h().state}
        aria-label={`${h().kind === "build" ? "Build" : "Research"}: ${h().detail.title}`}
      >
        <header>
          <Glyph state={glyph(h())} />
          <div>
            <h3 dir="auto">{h().detail.title}</h3>
            <p role="status">
              {h().detail.writing ? "Writing the prompt" : saying(h())}
              <Show when={project()}>{(name) => `, in ${name()}`}</Show>
              <Show when={next()}>{(name) => `, then it is built in ${name()}`}</Show>
            </p>
          </div>
        </header>
        <Show when={h().kind === "research" && h().state === "working"}>
          <Trail item={h()} />
        </Show>
        <Show when={writtenIn(h())?.answer}>
          {(answer) => (
            <div class="ho-answer">
              <Reply run={answer()} onOpenUrl={props.onOpenUrl} />
              <Show when={writtenIn(h())?.more}>
                <button type="button" class="ho-more" onClick={() => shell().openHandoff(h())}>
                  Read all of it
                </button>
              </Show>
            </div>
          )}
        </Show>
        <Show
          when={h().detail.writing}
          fallback={
            <details class="ho-exact">
              <summary>What it was asked</summary>
              <pre>{h().text}</pre>
            </details>
          }
        >
          <Button kind="quiet" onClick={() => stopWriting(h().id)}>
            Stop
          </Button>
        </Show>
        <Show when={!h().detail.writing && !startingBuild(h())}>
          <Actions item={h()} />
        </Show>
      </section>
    </article>
  );
}

/** In the research itself, where its pages open as sources. */
export function InquiryPart(props: { item: Handoff; onOpen: (sourceId: string) => void }) {
  const h = () => props.item;
  const [open, setOpen] = createSignal(false);
  const working = () => h().state === "working";
  const shown = () => working() || open();
  return (
    <section class="ho-part" data-state={h().state} aria-label="Looking things up">
      <header>
        <Glyph state={glyph(h())} />
        <div>
          <p role="status">{saying(h())}</p>
          <Show when={!working() && h().detail.searches.length > 0}>
            <button
              type="button"
              class="ho-more"
              aria-expanded={open()}
              onClick={() => setOpen(!open())}
            >
              {open() ? "Hide the searches" : "Show the searches"}
            </button>
          </Show>
        </div>
        <Actions item={h()} inPlace />
      </header>
      <Show when={shown()}>
        <Trail item={h()} onOpen={(page) => page.sourceId && props.onOpen(page.sourceId)} />
      </Show>
    </section>
  );
}
