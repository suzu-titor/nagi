import { createSignal, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { AgentRun, Note } from "../../lib/contracts";
import { AppError } from "../../lib/ipc";
import { Button } from "../../ui";
import { aboutPage } from "./about";
import { toNote } from "./citations";
import { shell } from "./page";
import { replyText } from "./turn";

/** What the person said the answer was for, so that the next step can be offered. */
export const offered = (run: AgentRun) =>
  run.mode === "ask" && run.state === "done" && !run.target && replyText(run)
    ? (aboutPage(run.text)?.then ?? null)
    : null;

/** Answers that were saved from here, so that a second press does not save them again. */
const [saved, setSaved] = createSignal<Record<string, Note>>({});

/** The next step of a request such as "save the findings", which takes one press. */
export function Offer(props: { run: AgentRun; title: string }) {
  const [busy, setBusy] = createSignal(false);
  const [problem, setProblem] = createSignal<string | null>(null);
  const note = () => saved()[props.run.id];
  const save = async () => {
    const here = workspace();
    if (!here || busy()) return;
    setBusy(true);
    setProblem(null);
    try {
      const [{ createPage }, { fitted }] = await Promise.all([
        import("../notebook/pages"),
        import("../notebook/cite"),
      ]);
      const { body, sources } = toNote(replyText(props.run), props.run.context);
      const made = await createPage({
        // The notebook that was used last, or a first one.
        ...{ workspaceId: here.id, notebookId: null, title: props.title },
        ...fitted(body, sources, []),
      });
      setSaved((all) => ({ ...all, [props.run.id]: made }));
    } catch (cause) {
      setProblem(cause instanceof AppError ? cause.message : "This could not be saved. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Show when={offered(props.run)}>
      {(what) => (
        <div class="cv-offer">
          <Show
            when={what() === "notebook"}
            fallback={
              <Button icon="build" onClick={() => shell().continueInBuild()}>
                Continue in Build
              </Button>
            }
          >
            <Show
              when={note()}
              fallback={
                <Button icon="notebook" disabled={busy()} onClick={() => void save()}>
                  Save to notebook
                </Button>
              }
            >
              {(made) => (
                <p role="status">
                  Saved to your notebook, with its sources.{" "}
                  <button type="button" class="cv-link" onClick={() => shell().showNote(made())}>
                    Show the page
                  </button>
                </p>
              )}
            </Show>
          </Show>
          <Show when={problem()}>{(why) => <p role="alert">{why()}</p>}</Show>
        </div>
      )}
    </Show>
  );
}
