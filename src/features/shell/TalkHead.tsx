import { createEffect, createSignal, on, onCleanup, Show } from "solid-js";
import { session } from "../../lib/app-state";
import { Icon, IconButton, modalOpen, play } from "../../ui";
import { conversation, newThread, threadId } from "../conversation";
import type { ShellController } from "./controller";
import { attempt, patchPanels } from "./data";
import { goToLayout } from "./navigate";
import { RecentConversations } from "./RecentConversations";
import { RenameField } from "./RenameField";
import { openSummary, passAll } from "./rail";
import { OriginMark } from "./ThreadRow";
import { useThreadActions } from "./thread-actions";
import { arrangement, setNarrowPane, setPeek } from "./view";
import "./talks.css";

/**
 * The head of the Ask panel. The name of the conversation opens the latest ones of this mode,
 * so none of them needs a trip to Build.
 */
export function TalkHead(props: {
  shell: ShellController;
  narrow: boolean;
  /** Absent where the panel is all there is. */
  onClose?: () => void;
}) {
  let head!: HTMLElement;
  let name: HTMLButtonElement | undefined;
  const [listing, setListing] = createSignal(false);
  const title = () => conversation.open?.thread.title ?? "New conversation";
  const origin = () => conversation.open?.thread.origin ?? null;
  const actions = useThreadActions({
    actions: () => props.shell.actions,
    root: () => head,
    rows: () => [],
    empty: () => name,
  });
  const close = (back = false) => {
    setListing(false);
    if (back) name?.focus();
  };
  createEffect(on([() => session.layout, threadId], () => close(), { defer: true }));

  /** Build holds the whole list. It shows everything once, and keeps its own filter. */
  const showAll = () => {
    close();
    goToLayout("build");
    passAll();
    if (props.narrow) setNarrowPane("tabs");
    else if (arrangement().compact) setPeek("keys");
    else patchPanels({ railOpen: true });
  };

  const Listing = () => {
    let box!: HTMLDivElement;
    const outside = (e: Event) => {
      const at = e.target as Element;
      // A menu or a question about one of the rows belongs to the list.
      if (head.contains(at) || at.closest(".ui-menu, dialog, .ui-toast")) return;
      close();
    };
    const away = () => close();
    addEventListener("pointerdown", outside, true);
    addEventListener("blur", away);
    onCleanup(() => {
      removeEventListener("pointerdown", outside, true);
      removeEventListener("blur", away);
    });
    requestAnimationFrame(() => {
      box.querySelector("input")?.focus();
      play(
        box,
        [
          { opacity: 0, translate: "0 -4px" },
          { opacity: 1, translate: "0 0" },
        ],
        "--t-tab",
      );
    });
    return (
      // biome-ignore lint/a11y/useSemanticElements: a <dialog> would take the page's place
      <div
        ref={box}
        class="tk-list"
        role="dialog"
        aria-label="Conversations"
        onKeyDown={(e) => {
          if (e.key !== "Escape" || e.defaultPrevented || modalOpen()) return;
          e.preventDefault();
          e.stopPropagation();
          close(true);
        }}
        onFocusOut={(e) => {
          const to = e.relatedTarget as Element | null;
          if (to && !head.contains(to) && !to.closest(".ui-menu, dialog")) close();
        }}
      >
        <RecentConversations
          origin={session.layout}
          limit={8}
          full={{ onAll: showAll }}
          onOpen={() => {
            close();
            props.shell.askNagi();
          }}
        />
      </div>
    );
  };

  return (
    <header ref={head} class="sh-panel-bar" data-talk>
      <Show
        when={actions.renaming() === null || actions.renaming() !== threadId()}
        fallback={
          <RenameField
            title={title()}
            onDone={(next) => {
              const t = openSummary();
              if (t) actions.renamed(t, next);
              requestAnimationFrame(() => name?.focus());
            }}
          />
        }
      >
        <h2>
          <button
            ref={name}
            type="button"
            class="tk-name"
            aria-haspopup="dialog"
            aria-expanded={listing()}
            title={title()}
            onClick={() => setListing((v) => !v)}
          >
            <span>{title()}</span>
            <Icon name="down" size={12} />
          </button>
        </h2>
      </Show>
      <Show when={origin() !== session.layout && origin()}>
        {(from) => <OriginMark origin={from()} />}
      </Show>
      <IconButton
        icon="plus"
        label="New conversation"
        onClick={() =>
          void attempt("Couldn't start a conversation", newThread).then(props.shell.askNagi)
        }
      />
      <Show when={openSummary()}>
        {(t) => (
          <IconButton
            icon="more"
            label="More for this conversation"
            aria-haspopup="menu"
            onClick={(e) => actions.menu(e.currentTarget, t())}
          />
        )}
      </Show>
      <Show when={props.onClose}>
        <IconButton
          icon="close"
          size={14}
          label="Close Ask Nagi"
          onClick={() => props.onClose?.()}
        />
      </Show>
      <Show when={listing()}>
        <Listing />
      </Show>
      <actions.Confirm />
    </header>
  );
}
