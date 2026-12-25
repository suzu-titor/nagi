import { createSignal, onMount } from "solid-js";
import { workspace } from "../../../lib/app-state";
import { call } from "../../../lib/ipc";
import { Button, showToast } from "../../../ui";
import { openPage } from "../../notebook";
import { attempt } from "../../shell/data";
import { showNotebook } from "../../shell/view";
import { kept } from "../kept";
import { NO_NOTE, repairNote } from "../lists";

export const note = kept("notes", NO_NOTE, repairNote);

/** The first line makes the title, as it does in a notebook. */
export const noteTitle = (text: string) =>
  (text.trim().split("\n")[0] ?? "").replace(/^#+\s*/, "").slice(0, 80) || "Quick note";

export function Notes() {
  const [keeping, setKeeping] = createSignal(false);
  onMount(() => void note.load());

  const keep = async () => {
    const workspaceId = workspace()?.id;
    const body = note.value().text.trim();
    if (!workspaceId || !body || keeping()) return;
    setKeeping(true);
    await attempt("Couldn't keep the note", async () => {
      const page = await call("note_create", {
        workspaceId,
        notebookId: null,
        title: noteTitle(body),
        body,
        sources: [],
      });
      const show = () => {
        if (page.workspaceId === workspace()?.id) openPage(page.notebookId, page.id);
        showNotebook();
      };
      showToast("Kept in Notebook", { action: { label: "Show", run: show } });
    });
    setKeeping(false);
  };

  return (
    <div class="nt-notes">
      <textarea
        aria-label="Quick note"
        placeholder="Write something down"
        disabled={!note.loaded()}
        value={note.value().text}
        onInput={(e) => note.set({ text: e.currentTarget.value })}
        onBlur={() => void note.flush()}
      />
      <div class="nt-foot">
        <Button kind="quiet" disabled={!note.value().text.trim() || keeping()} onClick={keep}>
          Keep in notebook
        </Button>
      </div>
    </div>
  );
}
