import { createMemo, onCleanup, onMount } from "solid-js";
import { tabs } from "../../../lib/app-state";
import { AddressField } from "../../shell/AddressField";
import { usePage } from "../context";
import { offerSearchField } from "../search-field";

/**
 * The page's own search field: the address field itself, so it suggests and opens
 * exactly as the one in the toolbar does.
 */
export function Search() {
  const page = usePage();
  let root!: HTMLDivElement;
  const tab = createMemo(() => tabs.find((t) => t.id === page.tabId()));
  onMount(() => {
    const input = root.querySelector("input");
    if (input) onCleanup(offerSearchField(page.tabId(), input));
  });
  return (
    <div class="nt-search" ref={root}>
      <AddressField
        page
        tab={tab()}
        runtime={undefined}
        bookmarked={false}
        coming={false}
        onSubmit={(text) => void page.shell.navigate(text, page.tabId())}
        onSelectTab={page.shell.selectTab}
        onToggleBookmark={() => {}}
      />
    </div>
  );
}
