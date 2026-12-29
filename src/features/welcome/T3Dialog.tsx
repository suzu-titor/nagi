/** Threads from T3 Code: which ones come over, and what became of them. */
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onMount,
  Show,
} from "solid-js";
import { setWorkspaces } from "../../lib/app-state";
import type { T3Brought, T3Project } from "../../lib/commands/system";
import { AppError, call } from "../../lib/ipc";
import { Button, Dialog } from "../../ui";
import { refreshAll } from "../shell/rail";
import { ago } from "../shell/threads";
import { newBuild } from "../t3";
import { canCome, messagesOf, sayThreads, threadsOf } from "./model";
import "./welcome.css";

const PROMISE =
  "Nagi copies what you wrote, what the agents answered and the dates. T3 Code keeps its own copy, nothing leaves this computer, and no agent starts.";
const TRUST = " The projects are trusted then, so you can go on in Build.";

function Threads(props: {
  project: T3Project;
  chosen: ReadonlySet<string>;
  busy: boolean;
  choose: (ids: string[], on: boolean) => void;
}) {
  const name = createUniqueId();
  const now = Date.now();
  const can = () => canCome(props.project);
  const picked = () => can().filter((id) => props.chosen.has(id)).length;
  return (
    <section class="wl-t3" aria-labelledby={name}>
      <label class="wl-choice" title={props.project.folder}>
        <span class="wl-what">
          <span id={name}>{props.project.name}</span>
          <Show when={!props.project.here}>
            <small>Its folder has moved or is gone, so these can't come over.</small>
          </Show>
        </span>
        <Show when={can().length > 0}>
          <input
            type="checkbox"
            aria-label={`Everything in ${props.project.name}`}
            disabled={props.busy}
            checked={picked() === can().length}
            ref={(box) =>
              createEffect(() => {
                box.indeterminate = picked() > 0 && picked() < can().length;
              })
            }
            onChange={(e) => props.choose(can(), e.currentTarget.checked)}
          />
        </Show>
      </label>
      <ul>
        <For each={props.project.threads}>
          {(thread) => (
            <li>
              <label
                class="wl-choice"
                data-off={thread.brought || !props.project.here || undefined}
              >
                <span class="wl-what">
                  <span class="wl-title">{thread.title}</span>
                  <small>
                    {messagesOf(thread.messages)}, {ago(thread.updatedAt, now).long}
                  </small>
                </span>
                <Show
                  when={!thread.brought}
                  fallback={<small class="wl-had">In Nagi already</small>}
                >
                  <input
                    type="checkbox"
                    disabled={props.busy || !props.project.here}
                    checked={props.chosen.has(thread.id)}
                    onChange={(e) => props.choose([thread.id], e.currentTarget.checked)}
                  />
                </Show>
              </label>
            </li>
          )}
        </For>
      </ul>
    </section>
  );
}

function Form(props: { onClose: () => void }) {
  const [projects, setProjects] = createSignal<T3Project[] | null>(null);
  const [chosen, setChosen] = createSignal<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = createSignal(false);
  const [problem, setProblem] = createSignal<string | null>(null);
  const [brought, setBrought] = createSignal<T3Brought | null>(null);
  const all = createMemo(() => (projects() ?? []).flatMap(canCome));

  const said = (cause: unknown) =>
    setProblem(cause instanceof AppError ? cause.message : "That didn't work. Try again.");
  const look = async () => {
    const found = await call("bring_t3_look");
    setProjects(found);
    return found;
  };
  onMount(() => {
    void look()
      .then((found) => setChosen(new Set(found.flatMap(canCome))))
      .catch(said);
  });

  const choose = (ids: string[], on: boolean) => {
    setBrought(null);
    setProblem(null);
    setChosen((now) => new Set(on ? [...now, ...ids] : [...now].filter((id) => !ids.includes(id))));
  };
  const take = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const done = await call("bring_t3_take", { threads: [...chosen()] });
      setChosen(new Set<string>());
      // They are in Nagi now. Only this window may still be behind.
      await look().catch(() => {});
      setBrought(done);
      await call("workspace_list").then(setWorkspaces, () => {});
      await refreshAll().catch(() => {});
    } catch (cause) {
      said(cause);
    } finally {
      setBusy(false);
    }
  };
  const status = () => {
    const done = brought();
    return problem() ?? (done ? sayThreads(done) : PROMISE + (newBuild() ? TRUST : ""));
  };
  const nothing = () => projects()?.length === 0;

  return (
    <div class="wl-bring">
      <p role="status">{status()}</p>
      <Show
        when={projects()?.length}
        fallback={
          <Show when={!problem()}>
            <p class="wl-empty">
              {nothing() ? "There are no threads in T3 Code yet." : "Looking at your threads…"}
            </p>
          </Show>
        }
      >
        <div class="wl-t3s">
          <For each={projects()}>
            {(project) => (
              <Threads project={project} chosen={chosen()} busy={busy()} choose={choose} />
            )}
          </For>
        </div>
      </Show>
      <div class="sh-form-buttons">
        <Show
          when={all().length > 0 && !(brought() && chosen().size === 0)}
          fallback={
            <Button kind="primary" onClick={() => props.onClose()}>
              Done
            </Button>
          }
        >
          <Button
            kind="quiet"
            class="wl-every"
            disabled={busy()}
            onClick={() => choose(all(), chosen().size < all().length)}
          >
            {chosen().size < all().length ? "Choose all" : "Choose none"}
          </Button>
          <Button kind="quiet" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button kind="primary" disabled={!chosen().size || busy()} onClick={() => void take()}>
            {busy()
              ? "Bringing them over…"
              : chosen().size
                ? `Bring ${threadsOf(chosen().size)} over`
                : "Bring over"}
          </Button>
        </Show>
      </div>
    </div>
  );
}

export function T3Dialog(props: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={props.open} title="From T3 Code" onClose={props.onClose}>
      <Show when={props.open}>
        <Form onClose={props.onClose} />
      </Show>
    </Dialog>
  );
}
