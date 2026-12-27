/** A small conversation beside the open one, in a tab of Build's right panel. */
import { createEffect, createSignal, For, on, Show } from "solid-js";
import { Button, Icon, IconButton, type MenuItem, openMenu, showToast } from "../../ui";
import { openBuildFile } from "../conversation/Conversation";
import { talkItem } from "../conversation/mentions";
import { Reply } from "../conversation/Reply";
import {
  addContext,
  canUse,
  focusComposer,
  fullName,
  loadProviders,
  providers,
  threadId,
} from "../conversation/state";
import { isActive } from "../conversation/turn";
import { STATE } from "../conversation/words";
import {
  answerer,
  answering,
  deleteSide,
  lookBeside,
  pickAnswerer,
  possible,
  problem,
  sendingSide,
  sendSide,
  showSide,
  side,
  sideRuns,
  sides,
  sideText,
  stopSide,
  stranger,
  wanted,
  writeSide,
} from "./state";
import "../conversation/conversation.css";
import "../conversation/work.css";
import "../conversation/composer.css";
import "./sidechat.css";

const NEAR_END = 80;
const TALLEST = 200;

export function SideChat(props: { onOpenUrl: (url: string) => void }) {
  let scroller!: HTMLElement;
  let box: HTMLTextAreaElement | undefined;
  let following = true;
  const [asking, setAsking] = createSignal(false);

  if (!providers()) void loadProviders().catch(() => {});
  createEffect(
    on(threadId, (id) => {
      setAsking(false);
      following = true;
      if (id) void lookBeside(id).catch(() => {});
    }),
  );
  createEffect(on(wanted, () => queueMicrotask(() => box?.focus())));
  createEffect(() => {
    const text = sideText();
    if (!box) return;
    if (box.value !== text) box.value = text;
    box.style.height = "0";
    box.style.height = `${Math.min(TALLEST, box.scrollHeight)}px`;
  });
  // Follows the reply, unless the person has scrolled away from its end.
  createEffect(() => {
    JSON.stringify(sideRuns().at(-1)?.transcript.at(-1));
    sideRuns().length;
    if (following) requestAnimationFrame(() => scroller?.scrollTo(0, scroller.scrollHeight));
  });

  const title = () => (sideRuns().length ? side()?.thread.title : null) ?? "New side chat";
  const choose = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const others: MenuItem[] = sides().map((t) => ({
      label: t.title,
      checked: t.id === side()?.thread.id,
      onSelect: () => void showSide(t.id).catch(() => {}),
    }));
    openMenu(e.currentTarget, "Side chats", others);
  };
  const who = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const now = answerer();
    const items = (providers() ?? [])
      .filter((p) => canUse(p, "ask"))
      .flatMap((p) =>
        [null, ...p.models.map((m) => m.id)].map((model) => ({
          label: fullName(p, model),
          checked: now?.provider.id === p.id && now.model === model,
          onSelect: () => pickAnswerer(p.id, model),
        })),
      );
    openMenu(e.currentTarget, "Who answers", items);
  };
  const add = () => {
    const now = side();
    if (!now || !addContext(talkItem(now.thread, now.runs))) return;
    showToast("Added to your next message");
    focusComposer();
  };
  const send = () => {
    following = true;
    void sendSide();
  };

  return (
    <Show
      when={possible()}
      fallback={
        <div class="sc-none">
          <p>A side chat is about the conversation beside it. Send a first message there.</p>
        </div>
      }
    >
      <div class="sc-pane">
        <header class="sc-bar">
          <Show when={sides().length > 1} fallback={<h2>{title()}</h2>}>
            <button type="button" class="sc-title" aria-haspopup="menu" onClick={choose}>
              <span>{title()}</span>
              <Icon name="down" size={12} />
            </button>
          </Show>
          <Show when={sideRuns().length > 0}>
            <Button
              data-size="small"
              kind="quiet"
              disabled={!!answering()}
              title="Your next message in the conversation beside it will know what was said here"
              onClick={add}
            >
              Add to message
            </Button>
            <IconButton icon="plus" label="New side chat" onClick={() => void showSide(null)} />
            <IconButton
              icon="trash"
              label="Delete this side chat"
              disabled={!!answering()}
              onClick={() => setAsking(true)}
            />
          </Show>
        </header>
        <Show when={asking()}>
          <div class="sc-sure" role="alertdialog" aria-label="Delete this side chat?">
            <span>Delete this side chat for good?</span>
            <Button data-size="small" onClick={() => setAsking(false)}>
              Keep
            </Button>
            <Button
              data-size="small"
              kind="danger"
              onClick={() => {
                setAsking(false);
                void deleteSide();
              }}
            >
              Delete
            </Button>
          </div>
        </Show>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: hears Escape from the controls inside */}
        <div
          class="cv sc"
          data-build
          data-compact
          onKeyDown={(e) => {
            if (e.key === "Escape" && answering()) {
              e.preventDefault();
              e.stopPropagation();
              void stopSide();
            }
          }}
        >
          <section
            class="cv-scroll"
            ref={scroller}
            aria-label="Messages of the side chat"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling area must be reachable by keyboard
            tabIndex={0}
            onScroll={() => {
              const left = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
              following = left < NEAR_END;
            }}
          >
            <div class="cv-column">
              <Show when={sideRuns().length === 0}>
                <p class="sc-hint">
                  Ask about the conversation beside this. It is known here, and goes on undisturbed.
                </p>
              </Show>
              <For each={sideRuns()}>
                {(run) => (
                  <article class="cv-run">
                    <div class="cv-mine">
                      <p>
                        <span class="cv-mine-text">{run.text}</span>
                      </p>
                    </div>
                    <Reply run={run} onOpenUrl={props.onOpenUrl} onOpenFile={openBuildFile} build />
                    <Show when={isActive(run.state) || run.state !== "done" || run.message}>
                      <p
                        class="cv-state"
                        role="status"
                        data-turning={isActive(run.state) ? "" : undefined}
                      >
                        {STATE[run.state]}
                        <Show when={run.message}>. {run.message}</Show>
                      </p>
                    </Show>
                  </article>
                )}
              </For>
            </div>
          </section>
          <div class="cv-foot">
            <Show when={problem()}>
              {(text) => (
                <p class="sc-problem" role="alert">
                  {text()}
                </p>
              )}
            </Show>
            <Show when={stranger()}>
              {(p) => (
                <p class="sc-stranger">
                  {p().name} has not seen all of this conversation. It goes along with your
                  question.
                </p>
              )}
            </Show>
            <div class="cv-box bc-box">
              <textarea
                ref={box}
                rows={1}
                class="sc-text"
                aria-label="Ask in the side chat"
                placeholder="Ask about this"
                onInput={(e) => writeSide(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
                  e.preventDefault();
                  send();
                }}
              />
              <div class="bc-bar">
                <button
                  type="button"
                  class="bc-tool bc-model"
                  aria-haspopup="menu"
                  title="Who answers"
                  onClick={who}
                >
                  <strong>
                    {((a) => (a ? fullName(a.provider, a.model) : "Nobody can answer"))(answerer())}
                  </strong>
                </button>
                <span class="bc-gap" />
                <Show
                  when={answering()}
                  fallback={
                    <button
                      type="button"
                      class="bc-round"
                      aria-label={stranger() ? `Send to ${stranger()?.name}` : "Send"}
                      disabled={!sideText().trim() || sendingSide()}
                      onClick={send}
                    >
                      <Icon name="send" />
                    </button>
                  }
                >
                  <button
                    type="button"
                    class="bc-round"
                    data-stop=""
                    aria-label="Stop"
                    onClick={() => void stopSide()}
                  >
                    <Icon name="stop" size={14} />
                  </button>
                </Show>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Show>
  );
}
