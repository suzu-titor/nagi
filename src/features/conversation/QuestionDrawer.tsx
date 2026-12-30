import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import type { AskedChoice, AskedChoices } from "../../lib/commands/build";
import { AppError } from "../../lib/ipc";
import { Button, Icon } from "../../ui";
import { answerChoices, focusComposer } from "./state";

/**
 * Drawer docked above the message box when an agent asks one or more questions with
 * options. Supports number keys 1-9, multi-select, own answer, and stepping through
 * several questions.
 */
export function QuestionDrawer(props: { runId: string; asked: AskedChoices }) {
  const [step, setStep] = createSignal(0);
  const [collapsed, setCollapsed] = createSignal(false);
  const [picked, setPicked] = createSignal<Record<string, string[]>>({});
  const [custom, setCustom] = createSignal<Record<string, string>>({});
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  createEffect(
    on(
      () => props.asked.requestId,
      () => {
        setStep(0);
        setCollapsed(false);
        setPicked({});
        setCustom({});
        setError(null);
      },
    ),
  );

  const questions = () => props.asked.questions;
  const current = createMemo<AskedChoice | undefined>(() => questions()[step()]);
  const total = () => questions().length;
  const chosenFor = (id: string) => picked()[id] ?? [];
  const customFor = (id: string) => (custom()[id] ?? "").trim();

  const toggle = (q: AskedChoice, label: string) => {
    setError(null);
    setPicked((prev) => {
      const now = prev[q.id] ?? [];
      if (q.many) {
        const next = now.includes(label) ? now.filter((x) => x !== label) : [...now, label];
        return { ...prev, [q.id]: next };
      }
      return { ...prev, [q.id]: [label] };
    });
  };

  const answersOf = (q: AskedChoice): string[] => {
    const list = [...chosenFor(q.id)];
    const own = customFor(q.id);
    if (own) {
      if (q.many) list.push(own);
      else return [own];
    }
    return list;
  };

  const canAdvance = () => {
    const q = current();
    return q ? answersOf(q).length > 0 : false;
  };

  const allAnswered = () => questions().every((q) => answersOf(q).length > 0);

  const submit = async () => {
    if (busy() || !allAnswered()) return;
    setBusy(true);
    setError(null);
    const payload: Record<string, string[]> = {};
    for (const q of questions()) payload[q.id] = answersOf(q);
    try {
      await answerChoices(props.runId, props.asked.requestId, payload);
      focusComposer();
    } catch (e) {
      setError(e instanceof AppError ? e.message : "Couldn't send your answer. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const nextOrSubmit = () => {
    if (!canAdvance()) return;
    if (step() < total() - 1) setStep((s) => s + 1);
    else void submit();
  };

  // Number keys 1-9 choose options when the person is not typing in a field.
  createEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (collapsed() || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest("input, textarea, [contenteditable='true']")) return;
      const q = current();
      if (!q) return;
      if (/^[1-9]$/.test(e.key)) {
        const opt = q.options[Number(e.key) - 1];
        if (!opt) return;
        e.preventDefault();
        toggle(q, opt.label);
      } else if (e.key === "Enter" && canAdvance()) {
        e.preventDefault();
        nextOrSubmit();
      }
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  });

  return (
    <Show when={current()}>
      {(q) => (
        <section
          class="wk-drawer"
          aria-label={q().title || "Question from agent"}
          data-collapsed={collapsed() ? "" : undefined}
        >
          <header class="wk-drawer-head">
            <span class="wk-drawer-title">{q().title || "Question"}</span>
            <Show when={total() > 1}>
              <span class="wk-drawer-step">
                {step() + 1} of {total()}
              </span>
            </Show>
            <button
              type="button"
              class="wk-drawer-toggle"
              aria-expanded={!collapsed()}
              aria-label={collapsed() ? "Show question" : "Hide question"}
              onClick={() => setCollapsed((v) => !v)}
            >
              <Icon name={collapsed() ? "up" : "down"} size={14} />
            </button>
          </header>

          <Show when={!collapsed()}>
            <p class="wk-drawer-text">{q().text}</p>
            <div class="wk-drawer-opts">
              <For each={q().options}>
                {(opt, i) => {
                  const selected = () => chosenFor(q().id).includes(opt.label);
                  return (
                    <button
                      type="button"
                      class="wk-drawer-opt"
                      aria-pressed={selected()}
                      data-selected={selected() ? "" : undefined}
                      onClick={() => toggle(q(), opt.label)}
                    >
                      <span class="wk-drawer-ring" data-many={q().many ? "" : undefined}>
                        <Show when={selected()}>
                          <Show when={q().many} fallback={<span class="wk-drawer-dot" />}>
                            <Icon name="check" size={11} />
                          </Show>
                        </Show>
                      </span>
                      <span class="wk-drawer-opt-copy">
                        <span class="wk-drawer-opt-label">{opt.label}</span>
                        <Show when={opt.note}>
                          <span class="wk-drawer-opt-note">{opt.note}</span>
                        </Show>
                      </span>
                      <Show when={i() < 9}>
                        <kbd class="wk-drawer-key">{i() + 1}</kbd>
                      </Show>
                    </button>
                  );
                }}
              </For>
            </div>

            <div class="wk-drawer-own">
              <input
                type="text"
                class="wk-drawer-input"
                aria-label="Your own answer"
                placeholder="Or write your own answer"
                value={custom()[q().id] ?? ""}
                onInput={(e) => {
                  setError(null);
                  setCustom((prev) => ({ ...prev, [q().id]: e.currentTarget.value }));
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.isComposing && canAdvance()) {
                    e.preventDefault();
                    nextOrSubmit();
                  }
                }}
              />
            </div>

            <Show when={error()}>
              {(msg) => (
                <p class="wk-drawer-error" role="alert">
                  {msg()}
                </p>
              )}
            </Show>

            <footer class="wk-drawer-foot">
              <Show when={step() > 0}>
                <Button kind="quiet" disabled={busy()} onClick={() => setStep((s) => s - 1)}>
                  Previous
                </Button>
              </Show>
              <span class="wk-grow" />
              <Show
                when={step() < total() - 1}
                fallback={
                  <Button
                    kind="primary"
                    disabled={busy() || !allAnswered()}
                    onClick={() => void submit()}
                  >
                    Submit
                  </Button>
                }
              >
                <Button kind="primary" disabled={busy() || !canAdvance()} onClick={nextOrSubmit}>
                  Next
                </Button>
              </Show>
            </footer>
          </Show>
        </section>
      )}
    </Show>
  );
}
