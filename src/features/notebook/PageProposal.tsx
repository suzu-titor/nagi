import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import type { ContextAttachment, Note, PageSource } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { Button } from "../../ui";
import { isActive, replyText, runById } from "../conversation";
import { MarkdownText } from "../markdown";
import { askAgain, asks, providerName, recipient, replyForPage, takeFresh } from "./asks";
import { showTag } from "./cards";
import { citedIn, lookup, numbered } from "./cite";
import { titleOf } from "./linked";
import { nameOf, tell } from "./pages";
import { REPLY_TITLES } from "./requests";

const WHY = {
  failed: "This reply could not be finished.",
  interrupted: "Nagi closed before this reply was finished.",
  cancelled: "You stopped this reply.",
} as const;

/** A reply that waits for a decision, under the passage it is about. The page has not changed. */
export function PageProposal(props: {
  id: string;
  note: Note;
  onUse: (how: "replaced" | "inserted", body: string, sources: PageSource[]) => void;
  onDismiss: () => void;
  onSource: (source: PageSource, marker: HTMLElement) => void;
  onOpenNote: (id: string) => void;
  onOpenUrl: (url: string) => void;
  onBuild: (attachment: ContextAttachment) => void;
}) {
  const [before, setBefore] = createSignal(false);
  let root!: HTMLElement;
  const follow = takeFresh(props.id);
  const ask = () => asks.find((a) => a.id === props.id);
  const run = () => {
    const id = ask()?.runId;
    return id ? runById(id) : undefined;
  };
  const writing = () => !ask()?.error && (!run() || isActive(run()?.state ?? "running"));
  const done = () => run()?.state === "done";
  const reply = createMemo(() => {
    const now = run();
    return replyForPage(now ? replyText(now) : "", now?.context ?? [], props.note.sources);
  });
  const sources = () => [...props.note.sources, ...reply().sources];
  // Numbers go on from the page's own, as they would once the reply is in it.
  const numbers = createMemo(() => numbered(`${props.note.body}\n\n${reply().body}`, sources()));

  const title = () => {
    const action = ask()?.action;
    if (action === "ask") return run()?.text ?? ask()?.request?.text ?? "Reply";
    return action && action !== "compare" ? REPLY_TITLES[action] : "Reply";
  };
  /** Who wrote it, or who is being asked. */
  const who = () => {
    const provider = run()?.provider;
    return provider ? providerName(provider) : recipient();
  };
  const original = () => ask()?.original ?? "";
  const empty = () => done() && !reply().body;
  const usable = () => done() && !empty();
  const changed = () => original() !== "" && ask()?.found === false;
  /** An answer adds to the text. A rewrite takes its place. */
  const replaces = () =>
    original() !== "" && !changed() && !["ask", "explain"].includes(ask()?.action ?? "");
  const problem = () => {
    const now = run();
    if (ask()?.error) return ask()?.error;
    if (empty()) return "The reply was empty.";
    if (!now || isActive(now.state) || now.state === "done") return null;
    const why = WHY[now.state as keyof typeof WHY];
    return now.message && now.message !== why ? `${why} ${now.message}` : why;
  };
  const stop = async () => {
    const id = run()?.id;
    try {
      if (id) await call("agent_cancel", { runId: id });
    } catch (cause) {
      tell(cause, "The reply could not be stopped.");
    }
  };
  const use = (how: "replaced" | "inserted") => props.onUse(how, reply().body, reply().sources);
  const brief = (): ContextAttachment => ({
    kind: "note",
    id: `${props.note.id}:brief`,
    title: `Brief from ${nameOf(props.note)}`,
    content: reply().body,
    sources: citedIn(reply().body, sources()),
    part: true,
  });

  if (follow) {
    let manual = false;
    const bringIn = () => {
      if (manual || !root?.isConnected) return;
      const scroller = root.closest<HTMLElement>(".nb-scroll");
      if (!scroller) {
        root.scrollIntoView?.({ block: "nearest" });
        return;
      }
      const view = scroller.getBoundingClientRect();
      const box = root.getBoundingClientRect();
      if (view.height === 0 && box.height === 0) {
        root.scrollIntoView?.({ block: "nearest" });
        return;
      }
      const pad = 16;
      if (box.bottom > view.bottom - pad) {
        const need = box.bottom - view.bottom + pad;
        const room = Math.max(0, box.top - view.top - pad);
        scroller.scrollTop += Math.min(need, room);
      } else if (box.top < view.top + pad) {
        scroller.scrollTop -= view.top + pad - box.top;
      }
    };
    onMount(() => {
      const scroller = root.closest<HTMLElement>(".nb-scroll");
      const stop = () => {
        manual = true;
      };
      scroller?.addEventListener("wheel", stop, { passive: true });
      scroller?.addEventListener("pointerdown", stop, { passive: true });
      // Someone who writes on while the reply grows stays where they write.
      scroller?.addEventListener("keydown", stop);
      const sizes =
        typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => bringIn()) : null;
      sizes?.observe(root);
      const frame = requestAnimationFrame(bringIn);
      onCleanup(() => {
        cancelAnimationFrame(frame);
        sizes?.disconnect();
        scroller?.removeEventListener("wheel", stop);
        scroller?.removeEventListener("pointerdown", stop);
        scroller?.removeEventListener("keydown", stop);
      });
    });
    createEffect(() => {
      if (!writing()) requestAnimationFrame(bringIn);
    });
  }

  return (
    <section ref={root} class="nb-proposal" aria-label={title()} aria-busy={writing()}>
      <header>
        <b>{title()}</b>
        <Show when={who()}>{(name) => <span class="nb-from">{name()}</span>}</Show>
        <Show when={original()}>
          <button
            type="button"
            class="nb-quiet"
            aria-expanded={before()}
            onClick={() => setBefore((v) => !v)}
          >
            {before() ? "Hide original" : "Show original"}
          </button>
        </Show>
      </header>
      <Show when={ask()?.aside}>{(what) => <p class="nb-aside">{what()}</p>}</Show>
      <Show when={before()}>
        <div class="nb-before">
          <MarkdownText
            class="nb-text"
            source={original()}
            titleOf={titleOf}
            onOpenTag={showTag}
            onOpenNote={props.onOpenNote}
            onOpenUrl={props.onOpenUrl}
            cite={lookup(numbers(), sources())}
          />
        </div>
      </Show>
      <Show when={reply().body}>
        <MarkdownText
          class="nb-text"
          source={reply().body}
          titleOf={titleOf}
          onOpenTag={showTag}
          onOpenUrl={props.onOpenUrl}
          onOpenNote={props.onOpenNote}
          cite={lookup(numbers(), sources())}
          onCite={(id, marker) => {
            const source = sources().find((s) => s.id === id);
            if (source) props.onSource(source, marker);
          }}
        />
      </Show>
      <p class="ui-hidden" role="status">
        {usable() ? `${title()} is ready under the passage. Your page has not changed.` : ""}
      </p>
      <Show when={problem()}>
        <p class="nb-problem" role="alert">
          {problem()}
        </p>
      </Show>
      <Show when={usable() && changed()}>
        <p class="nb-problem">
          You changed this passage since you asked. Insert the reply below it instead.
        </p>
      </Show>
      <footer>
        <Show when={writing()}>
          <span class="nb-writing">Writing…</span>
          <Show when={run()}>
            <Button onClick={() => void stop()}>Stop</Button>
          </Show>
        </Show>
        <Show when={usable()}>
          <Show when={original()}>
            <Button
              kind={replaces() ? "primary" : "plain"}
              disabled={changed()}
              onClick={() => use("replaced")}
            >
              Replace
            </Button>
          </Show>
          <Button kind={replaces() ? "plain" : "primary"} onClick={() => use("inserted")}>
            Insert below
          </Button>
          <Show when={ask()?.action === "brief"}>
            <Button onClick={() => props.onBuild(brief())}>Build from this</Button>
          </Show>
        </Show>
        <Show when={ask()?.error || (problem() && !writing() && !usable())}>
          <Button kind="primary" onClick={() => askAgain(props.id)}>
            Try again
          </Button>
        </Show>
        <Show when={!writing()}>
          <Button kind="quiet" onClick={() => props.onDismiss()}>
            Dismiss
          </Button>
        </Show>
      </footer>
    </section>
  );
}
