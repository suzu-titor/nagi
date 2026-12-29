import { createEffect, createSignal, For, on, onMount, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import { AppError } from "../../lib/ipc";
import { Button, Icon, openMenu } from "../../ui";
import { chosenProvider, loadProviders, providers, unready, whyNot } from "../conversation";
import { Chip, Detail, ExactText } from "../conversation/ContextList";
import { exactText } from "../conversation/exact";
import { ProviderPicker } from "../conversation/SendOptions";
import { Microphone } from "../dictation/Microphone";
import { stop as stopDictation } from "../dictation/session";
import "../conversation/conversation.css";
import { begin, needs } from "./begin";
import { quoted } from "./collect";
import { questionMenu, setEditing } from "./dialog-state";
import {
  asDraft,
  chooseWho,
  chosenSources,
  extentOf,
  looksUp,
  lookUp,
  message,
  question,
  reading,
  setTrouble,
  takeOut,
  trouble,
  useQuestion,
  write,
} from "./question";
import { beginWith, WAYS, wayOf } from "./ways";

const [wanted, setWanted] = createSignal(0);
/** Puts the keyboard in the field of the home. */
export const focusQuestion = () => setWanted((n) => n + 1);

/** Where a research begins: a question, what goes along with it, and who answers. */
export function QuestionBox() {
  useQuestion();
  let box!: HTMLTextAreaElement;
  const [open, setOpen] = createSignal<string | null>(null);
  const [exact, setExact] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const using = () => chosenProvider(asDraft());

  onMount(() => {
    if (!providers()) {
      void loadProviders().catch((e) => setTrouble(e instanceof AppError ? e.message : null));
    }
  });
  createEffect(
    on(
      () => question.text,
      (text) => {
        if (box.value !== text) box.value = text;
        box.style.height = "auto";
        box.style.height = `${Math.min(box.scrollHeight + 2, 300)}px`;
      },
    ),
  );
  createEffect(on(wanted, () => requestAnimationFrame(() => box.focus()), { defer: true }));

  /** Why it can't be asked now, when that is not simply an empty field. */
  const blocked = (): string | null => {
    if (!providers()) return null;
    const who = using();
    if (!who) return unready("ask");
    const way = wayOf(question.text);
    return (
      whyNot(who, "ask") ??
      message().problem ??
      (way && !reading().length ? needs(way, chosenSources().length, question.chosen) : null)
    );
  };
  const nobody = () => !!providers() && (!using() || whyNot(using() as never, "ask") !== null);
  const ready = () =>
    !!using() && !blocked() && !busy() && !reading().length && question.text.trim() !== "";
  const ask = async () => {
    if (!ready()) return;
    stopDictation(box, "drop");
    setBusy(true);
    await begin();
    setBusy(false);
  };
  const startWith = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    openMenu(e.currentTarget, "Start with", [
      ...WAYS.map((way) => ({
        label: way.name,
        onSelect: () => {
          write(beginWith(way, question.text));
          requestAnimationFrame(() => {
            box.focus();
            box.setSelectionRange(box.value.length, box.value.length);
          });
        },
      })),
      "separator",
      { label: "Without a question…", onSelect: () => setEditing("new") },
    ]);
  const shown = () => question.chosen.find((c) => c.id === open());
  const goes = () =>
    message().context.filter((a) => shown()?.sources.some((s) => s.title === a.title));

  return (
    <section class="rs-question-box cv-composer" aria-label="Ask a question">
      <Show when={trouble()}>
        <p class="cv-notice" role="alert">
          {trouble()}
          <button type="button" class="cv-link" onClick={() => setTrouble(null)}>
            Close
          </button>
        </p>
      </Show>
      <div class="cv-box">
        <Show when={question.chosen.length + reading().length > 0}>
          <ul class="cv-chips" aria-label="Goes with this question">
            <For each={question.chosen}>
              {(item) => (
                <Chip
                  title={item.title}
                  detail={extentOf(item)}
                  open={open() === item.id}
                  onOpen={() => setOpen((now) => (now === item.id ? null : item.id))}
                  onRemove={() => {
                    takeOut(item.id);
                    box.focus();
                  }}
                />
              )}
            </For>
            <For each={reading()}>
              {(name) => (
                <li class="cv-chip rs-reading" role="status">
                  Reading {quoted(name)}…
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={shown()}>
          <Detail>
            <For each={goes()}>{(item) => <pre>{exactText(item)}</pre>}</For>
          </Detail>
        </Show>
        <textarea
          ref={box}
          rows={3}
          aria-label="Your question"
          placeholder="What do you want to look into?"
          readOnly={busy()}
          onInput={(e) => write(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
            e.preventDefault();
            void ask();
          }}
        />
        <Show when={exact()}>
          <ExactText mode="ask" helpers={false} provider={using()} prompt={message().prompt} />
        </Show>
        <div class="cv-bar">
          <button
            type="button"
            class="cv-add"
            aria-label="Add to your question"
            aria-haspopup="menu"
            onClick={(e) => openMenu(e.currentTarget, "Add to your question", questionMenu())}
          >
            <Icon name="plus" />
            <span class="cv-wide">Add</span>
          </button>
          <button type="button" class="cv-add" aria-haspopup="menu" onClick={startWith}>
            Start with
            <Icon name="down" size={12} />
          </button>
          <button
            type="button"
            class="cv-add"
            aria-pressed={looksUp()}
            title={
              looksUp()
                ? "Nagi searches the web, reads what it finds and writes it up with sources"
                : "Answers from what you added and what the assistant knows"
            }
            onClick={() => lookUp(!looksUp())}
          >
            <Icon name="search" size={14} />
            Search the web
          </button>
          <span class="rs-gap" />
          <ProviderPicker at={{ from: asDraft(), choose: chooseWho }} />
          <div class="cv-end">
            <Microphone box={() => box} message={() => workspace()?.id} />
            <Button kind="primary" disabled={!ready()} onClick={() => void ask()}>
              {looksUp() ? "Start research" : "Ask"}
            </Button>
          </div>
        </div>
      </div>
      <Show when={blocked() || message().said || question.text.trim() || question.chosen.length}>
        <div class="cv-terms">
          <Show when={blocked()}>
            {(why) => (
              <span role="status">
                {why()}{" "}
                <Show when={nobody()}>
                  <button
                    type="button"
                    class="cv-link"
                    onClick={() => void loadProviders().catch(() => {})}
                  >
                    Check again
                  </button>{" "}
                  or{" "}
                  <button type="button" class="cv-link" onClick={() => setEditing("new")}>
                    start without asking
                  </button>
                </Show>
              </span>
            )}
          </Show>
          <Show when={message().said}>
            <span role="status">{message().said}</span>
          </Show>
          <Show when={question.text.trim() || question.chosen.length}>
            <button
              type="button"
              class="cv-link cv-exact"
              aria-expanded={exact()}
              onClick={() => setExact((v) => !v)}
            >
              {exact() ? "Hide what will be sent" : "Show exactly what will be sent"}
            </button>
          </Show>
        </div>
      </Show>
    </section>
  );
}
