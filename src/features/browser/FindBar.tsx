import { createEffect, on, onCleanup, onMount, Show } from "solid-js";
import { runtime } from "../../lib/app-state";
import { IconButton } from "../../ui";
import { keysOf } from "../shell/shortcuts";
import { closeFind, type Finding, finding, findStep, lookFor, pageLoaded } from "./find";
import { comesOnScreen } from "./on-screen";

const withoutPlace = (url: string | undefined) => url?.split("#")[0];

/** How far the search has come, in words. */
function progress(find: Finding): string {
  if (!find.text || find.problem || find.count === null) return "";
  if (find.count === 0) return "No matches";
  return find.at ? `${find.at} of ${find.count}` : `${find.count} found`;
}

function Instrument(props: { tabId: string; find: Finding }) {
  let input!: HTMLInputElement;
  createEffect(
    on(
      () => props.find.asked,
      () => {
        input.focus();
        input.select();
      },
    ),
  );
  const none = () => !props.find.count;
  return (
    <div class="browser-find">
      <search
        class="ui-float"
        aria-label="Find in page"
        onKeyDown={(e) => {
          if (e.key !== "Escape" || e.isComposing) return;
          e.preventDefault();
          e.stopPropagation();
          closeFind(props.tabId);
        }}
      >
        <input
          ref={input}
          type="text"
          aria-label="Find in page"
          placeholder="Find in page"
          spellcheck={false}
          autocomplete="off"
          value={props.find.text}
          onInput={(e) => lookFor(props.tabId, { text: e.currentTarget.value })}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.isComposing) return;
            e.preventDefault();
            findStep(props.tabId, e.shiftKey);
          }}
        />
        <span class="browser-find-count" role="status">
          {progress(props.find)}
        </span>
        <button
          type="button"
          class="browser-find-case"
          aria-label="Match case"
          aria-pressed={props.find.matchCase}
          title="Match case"
          onClick={() => lookFor(props.tabId, { matchCase: !props.find.matchCase })}
        >
          Aa
        </button>
        <IconButton
          icon="up"
          size={15}
          label="Previous match"
          keys={keysOf("findPrevious")}
          disabled={none()}
          onClick={() => findStep(props.tabId, true)}
        />
        <IconButton
          icon="down"
          size={15}
          label="Next match"
          keys={keysOf("findNext")}
          disabled={none()}
          onClick={() => findStep(props.tabId, false)}
        />
        <IconButton
          icon="close"
          size={14}
          label="Close find"
          keys="Esc"
          onClick={() => closeFind(props.tabId)}
        />
      </search>
      <Show when={props.find.problem}>{(why) => <p role="alert">{why()}</p>}</Show>
    </div>
  );
}

/**
 * Finding on the page underneath. The page is a window of its own that nothing here can be
 * drawn over, so the instrument has room above it, and only while it is out.
 */
export function FindBar(props: { tabId: string }) {
  createEffect(() => onCleanup(comesOnScreen(props.tabId)));
  onMount(() => {
    let at = { id: props.tabId, url: withoutPlace(runtime[props.tabId]?.url) };
    createEffect(
      on(
        () => [props.tabId, runtime[props.tabId]?.loading] as const,
        ([id, loading], before) => {
          const url = withoutPlace(runtime[id]?.url);
          if (id === at.id && before?.[1] && !loading) pageLoaded(id, url === at.url);
          if (!loading || id !== at.id) at = { id, url };
        },
      ),
    );
  });
  return (
    <Show when={finding(props.tabId)}>
      {(find) => <Instrument tabId={props.tabId} find={find()} />}
    </Show>
  );
}
