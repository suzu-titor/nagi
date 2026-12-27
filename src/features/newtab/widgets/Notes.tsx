import { createEffect, createSignal, onMount } from "solid-js";
import { Button } from "../../../ui";
import { lastNote, openWall, remember } from "../../sticky/open";
import { loadStickies, openSheet, removeSticky, stickyOf } from "../../sticky/state";
import { sameText } from "../../sticky/words";

/** The sticky note that was written on last, on the page itself. */
export function Notes() {
  let area!: HTMLTextAreaElement;
  const [ready, setReady] = createSignal(false);
  const [sheet, setSheet] = createSignal(openSheet({ sources: [] }));
  const last = () => {
    const id = lastNote();
    return openSheet(id ? { id } : { sources: [] });
  };
  onMount(async () => {
    await loadStickies();
    // Whoever was quicker has begun a new one.
    if (!sheet().text()) setSheet(last());
    setReady(true);
  });
  createEffect(() => {
    const id = sheet().id();
    // Deleted elsewhere, it makes room for the one before.
    if (id && ready() && !stickyOf(id)) setSheet(last());
  });
  createEffect(() => {
    const text = sheet().text();
    if (!sameText(area.value, text)) area.value = text;
  });
  const fresh = () => {
    const id = sheet().id();
    if (id && !sheet().text().trim()) void removeSticky(id);
    setSheet(openSheet({ sources: [] }));
    area.focus();
  };
  return (
    <div class="nt-notes">
      <textarea
        ref={area}
        aria-label="Note"
        placeholder="Write something down"
        onInput={(e) => sheet().write(e.currentTarget.value)}
        onBlur={() => {
          const id = sheet().id();
          if (id) remember("last", id);
        }}
      />
      <div class="nt-foot">
        <Button kind="quiet" onClick={() => openWall()}>
          All notes
        </Button>
        <Button kind="quiet" disabled={!sheet().text().trim()} onClick={fresh}>
          New note
        </Button>
      </div>
    </div>
  );
}
