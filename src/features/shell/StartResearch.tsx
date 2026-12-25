import { createSignal, createUniqueId, For, Show } from "solid-js";
import type { ThreadContent } from "../../lib/contracts";
import { AppError } from "../../lib/ipc";
import { Button, Dialog, showToast } from "../../ui";
import { pagesIn, startResearch } from "../research/from-talk";
import { setStarting } from "./between";
import { siteName } from "./sites";
import "./page-actions.css";
import "./talks.css";

const TITLE = 80;

/** Says what a research would keep of a conversation, before it is made. */
export default function StartResearch(props: { talk: ThreadContent }) {
  const form = createUniqueId();
  const { thread, runs } = props.talk;
  // "Summarize this page" is no question, so only a real one is suggested.
  const asked = runs.map((r) => r.text.trim()).find((text) => text.endsWith("?")) ?? "";
  const pages = pagesIn(runs);
  const passages = pages.filter((p) => p.kind === "selection").length;
  const [title, setTitle] = createSignal(thread.title.slice(0, TITLE));
  const [question, setQuestion] = createSignal(asked.slice(0, 500));
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const close = () => setStarting(null);
  const said = () => {
    if (!pages.length) return "This conversation has no pages yet. You can add some later.";
    const kept = "These pages become its sources, as Nagi read them. Nothing is read again.";
    return passages ? `${kept} Where you only shared a passage, only the passage is kept.` : kept;
  };
  const start = async () => {
    if (!title().trim() || busy()) return;
    setBusy(true);
    setError(null);
    try {
      const about = { title: title().trim(), question: question().trim() };
      await startResearch(thread, about, pages);
      close();
    } catch (e) {
      if (e instanceof AppError && e.code === "partial") {
        showToast(e.message, { error: true });
        return close();
      }
      setError(e instanceof AppError ? e.message : "The research could not be made. Try again.");
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      title="Start research from this"
      onClose={close}
      footer={
        <>
          <Button kind="quiet" onClick={close}>
            Cancel
          </Button>
          <Button kind="primary" type="submit" form={form} disabled={!title().trim() || busy()}>
            Start research
          </Button>
        </>
      }
    >
      <form
        id={form}
        class="pa-form tk-form"
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        <label>
          <span>Title</span>
          <input
            type="text"
            autofocus
            maxLength={TITLE}
            value={title()}
            onInput={(e) => setTitle(e.currentTarget.value)}
          />
        </label>
        <label>
          <span>What do you want to find out?</span>
          <textarea
            rows={2}
            value={question()}
            onInput={(e) => setQuestion(e.currentTarget.value)}
          />
        </label>
        <p>{said()}</p>
        <Show when={pages.length > 0}>
          <ul class="tk-pages" aria-label="Pages to keep">
            <For each={pages}>
              {(page) => (
                <li>
                  <span>{page.title}</span>
                  <small>
                    {page.kind === "selection" ? "A passage" : siteName(page.url ?? "")}
                  </small>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={error()}>
          <p class="pa-problem" role="alert">
            {error()}
          </p>
        </Show>
      </form>
    </Dialog>
  );
}
