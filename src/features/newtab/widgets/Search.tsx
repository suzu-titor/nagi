import { createMemo, onCleanup, onMount, Show } from "solid-js";
import { session, tabs } from "../../../lib/app-state";
import { AddressField } from "../../shell/AddressField";
import { NEW_TAB } from "../../shell/sites";
import { usePage } from "../context";
import { offerSearchField } from "../search-field";

/** What was typed in a tab that is not on screen. */
const words = new Map<string, string>();

/**
 * The page's own search field: the address field itself, so it suggests and opens
 * exactly as the one in the toolbar does.
 */
function Field(props: { tabId: string | undefined }) {
  const page = usePage();
  let root!: HTMLDivElement;
  const tab = createMemo(() => tabs.find((t) => t.id === props.tabId));
  onMount(() => {
    const input = root.querySelector("input");
    if (!input) return;
    onCleanup(offerSearchField(props.tabId, input));
    const id = props.tabId ?? "";
    input.value = words.get(id) ?? "";
    words.delete(id);
    onCleanup(() => {
      // Left for another tab. One that has gone on to a page has no use for them.
      const stays = session.activeTabId !== id && tabs.find((t) => t.id === id)?.url === NEW_TAB;
      if (stays && input.value) words.set(id, input.value);
    });
  });
  return (
    <div class="nt-search" ref={root}>
      <AddressField
        page
        tab={tab()}
        runtime={undefined}
        bookmarked={false}
        coming={false}
        onSubmit={(text, aside) => void page.shell.navigate(text, props.tabId, aside)}
        onSelectTab={page.shell.selectTab}
        onToggleBookmark={() => {}}
      />
    </div>
  );
}

export function Search() {
  const page = usePage();
  // A field of its own for each tab: the page stays while the tab under it changes,
  // and what was typed for one tab never shows in another.
  return (
    <Show when={page.tabId() ?? "none"} keyed>
      {(id) => <Field tabId={id === "none" ? undefined : id} />}
    </Show>
  );
}
