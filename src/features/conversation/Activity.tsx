import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import type { AgentRun } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { Icon, IconButton, showToast } from "../../ui";
import { Glyph } from "./Helpers";
import { conversation, runs } from "./state";
import { stepWords } from "./steps";
import { isActive } from "./turn";
import { STATE } from "./words";

/** The time a run has taken so far, as on a clock. */
const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const minutes = Math.floor(s / 60);
  return minutes < 60
    ? `${minutes}:${two(s % 60)}`
    : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(s % 60)}`;
};

/** The last thing it did, such as the file it changed. */
function doing(run: AgentRun): string {
  if (run.state !== "running") return STATE[run.state];
  const last = run.transcript.findLast((i) => i.kind === "tool");
  if (last?.kind !== "tool") return STATE.running;
  const { verb, detail } = stepWords(last, true);
  return detail ? `${verb} ${detail}` : verb;
}

/**
 * Everyone who works in this conversation, once helpers do. Each can be stopped by
 * itself. With a single reply under way, Stop beside the message box is enough.
 */
export function Activity() {
  const working = createMemo(() =>
    [
      ...runs().map((run) => ({ run, name: "This conversation" })),
      ...(conversation.open?.helpers ?? []).flatMap((h) =>
        h.runs.map((run) => ({ run, name: h.thread.title })),
      ),
    ].filter(({ run }) => isActive(run.state)),
  );
  const helping = () => working().some(({ run }) => !runs().some((r) => r.id === run.id));
  const [open, setOpen] = createSignal(false);
  const [now, setNow] = createSignal(Date.now());
  createEffect(() => {
    if (!helping()) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    onCleanup(() => clearInterval(tick));
  });
  const stop = (run: AgentRun) =>
    void call("agent_cancel", { runId: run.id }).catch((e) =>
      showToast(e instanceof AppError ? e.message : "Couldn't stop it. Try again.", {
        error: true,
      }),
    );
  const count = () => `${working().length} ${working().length === 1 ? "agent" : "agents"} working`;
  const names = () => working().map((w) => w.name);

  return (
    <Show when={helping()}>
      <section class="cv-activity" aria-label="Working now">
        <button
          type="button"
          aria-expanded={open()}
          aria-label={count()}
          onClick={() => setOpen((v) => !v)}
        >
          <Glyph state="running" />
          <span class="cv-activity-count">{count()}</span>
          <span class="cv-activity-names">{names().join(", ")}</span>
          <Icon name={open() ? "down" : "right"} size={12} />
        </button>
        <Show when={open()}>
          <ul>
            <For each={working().map((w) => w.run.id)}>
              {(id) => {
                const item = () => working().find((w) => w.run.id === id);
                return (
                  <Show when={item()}>
                    {(w) => (
                      <li>
                        <Glyph state={w().run.state} />
                        <span class="cv-activity-name">{w().name}</span>
                        <span class="cv-activity-doing">{doing(w().run)}</span>
                        <Show when={w().run.startedAt}>
                          {(at) => <time>{clock(now() - at())}</time>}
                        </Show>
                        <IconButton
                          icon="close"
                          size={14}
                          label={
                            w().name === "This conversation"
                              ? "Stop this conversation and its helpers"
                              : `Stop ${w().name}`
                          }
                          onClick={() => stop(w().run)}
                        />
                      </li>
                    )}
                  </Show>
                );
              }}
            </For>
          </ul>
        </Show>
      </section>
    </Show>
  );
}
