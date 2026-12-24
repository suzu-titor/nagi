import { createEffect, createSignal, Show } from "solid-js";
import type { Tab, TabRuntime } from "../../lib/contracts";
import { Icon, IconButton } from "../../ui";
import { isInsecure, NEW_TAB, siteName } from "./sites";

/** Shows just the site until you use it, then the whole address. */
export function AddressField(props: {
  tab: Tab | undefined;
  runtime: TabRuntime | undefined;
  bookmarked: boolean;
  onSubmit: (text: string) => void;
  onToggleBookmark: () => void;
}) {
  let input!: HTMLInputElement;
  const [editing, setEditing] = createSignal(false);
  const url = () => props.runtime?.url ?? props.tab?.url ?? "";
  const isPage = () => url() !== "" && url() !== NEW_TAB;
  const full = () => (isPage() ? url() : "");

  // Follow the page, but never replace what someone is typing.
  createEffect(() => {
    const shown = editing() ? null : isPage() ? siteName(url()) : "";
    if (shown !== null) input.value = shown;
  });
  createEffect((before: string | undefined) => {
    const id = props.tab?.id;
    if (id !== before && editing()) {
      input.value = full();
      input.select();
    }
    return id;
  });

  return (
    <div
      class="sh-address"
      data-editing={editing() ? "" : undefined}
      data-loading={props.runtime?.loading ? "" : undefined}
    >
      <span class="sh-address-lead">
        <Show when={isPage() && !editing()} fallback={<Icon name="search" size={14} />}>
          <Show when={isInsecure(url())} fallback={<Icon name="lock" size={14} />}>
            <span class="sh-insecure">Not secure</span>
          </Show>
        </Show>
      </span>
      <input
        ref={input}
        id="nagi-address"
        type="text"
        aria-label="Address or search"
        placeholder="Search or enter an address"
        spellcheck={false}
        autocomplete="off"
        title={isPage() ? url() : undefined}
        onFocus={() => {
          setEditing(true);
          input.value = full();
          input.select();
        }}
        onBlur={() => setEditing(false)}
        // The first click selects everything instead of placing the caret.
        onMouseDown={(e) => {
          if (document.activeElement !== input) {
            e.preventDefault();
            input.focus();
          }
        }}
        onKeyDown={(e) => {
          if (e.isComposing) return;
          if (e.key === "Enter" && input.value.trim()) {
            const text = input.value.trim();
            input.blur();
            props.onSubmit(text);
          } else if (e.key === "Escape") {
            if (input.value === full()) input.blur();
            else {
              input.value = full();
              input.select();
            }
          }
        }}
      />
      <Show when={isPage()} fallback={<span class="sh-address-lead" />}>
        <IconButton
          icon="star"
          filled={props.bookmarked}
          label={props.bookmarked ? "Remove bookmark" : "Bookmark this page"}
          onClick={() => props.onToggleBookmark()}
        />
      </Show>
    </div>
  );
}
