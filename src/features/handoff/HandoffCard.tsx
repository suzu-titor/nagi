import { createSignal, For, Match, Show, Switch } from "solid-js";
import { workspaces } from "../../lib/app-state";
import type { FoundPage, Handoff } from "../../lib/commands/handoffs";
import { AppError } from "../../lib/ipc";
import { Button, showToast } from "../../ui";
import { Glyph } from "../conversation/Helpers";
import { shell } from "../conversation/page";
import { providers } from "../conversation/state";
import { SiteMark } from "../shell/SiteDialog";
import { siteName } from "../shell/sites";
import "./handoff.css";

const many = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const read = (h: Handoff) => h.detail.pages.filter((p) => p.state === "kept").length;

/** What it is doing right now, or how it ended, in one sentence. */
export function saying(h: Handoff): string {
  const { step, needs, problem, who } = h.detail;
  const name = providers()?.find((p) => p.id === who.provider)?.name ?? "The agent";
  if (h.kind === "build") {
    if (h.state === "working") {
      return needs === "answer" ? `${name} waits for your answer` : `${name} is building`;
    }
    if (h.state === "done") {
      return needs === "review" ? "Finished, with changes to look at" : "Finished";
    }
    return problem ? `Stopped. ${problem}` : "Stopped";
  }
  if (h.state === "done") {
    return read(h) ? `Written up from ${many(read(h), "page")}` : "Written up from what was here";
  }
  if (h.state === "failed") return problem ?? "Something went wrong.";
  if (h.state === "stopped") return "Stopped";
  return {
    plan: "Working out what to search for",
    search: "Searching the web",
    read: read(h) ? `Reading, ${many(read(h), "page")} so far` : "Reading what it found",
    write: read(h) ? `Writing up ${many(read(h), "page")}` : "Writing it up",
    work: "Working",
  }[step];
}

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
  return (
    <div class="ho-do">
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
export function HandoffCard(props: { item: Handoff }) {
  const h = () => props.item;
  const project = () =>
    h().kind === "build" && workspaces().find((w) => w.id === h().workspaceId)?.name;
  return (
    <article class="cv-run ho-run">
      <div class="cv-mine">
        <p>{h().text}</p>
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
              {saying(h())}
              <Show when={project()}>{(name) => `, in ${name()}`}</Show>
            </p>
          </div>
        </header>
        <Show when={h().kind === "research" && h().state === "working"}>
          <Trail item={h()} />
        </Show>
        <Actions item={h()} />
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
