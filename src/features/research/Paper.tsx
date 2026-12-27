/** What Nagi wrote about the question, open to be read where the research begins. */
import { Show } from "solid-js";
import type { Note, PageSource } from "../../lib/contracts";
import { Button, showToast } from "../../ui";
import { reveal } from "../conversation";
import { isSafeOpenUrl, MarkdownText } from "../markdown";
import { lookup, numbered } from "../notebook/cite";
import { many, openLive } from "./collect";
import { attempt } from "./state";

const open = (url: string) => void attempt("The page could not be opened.", () => openLive(url));

export function Paper(props: { note: Note; onEdit: () => void }) {
  const numbers = () => numbered(props.note.body, props.note.sources);
  /** The passage opens in the text that was kept, with its place marked. */
  const show = async ({ url, excerpt }: PageSource) => {
    if (!excerpt && isSafeOpenUrl(url)) return open(url);
    const result = await reveal({ url, text: excerpt ?? "" });
    if (result === "failed") showToast("The source could not be opened.", { error: true });
  };
  return (
    <article class="rs-paper" aria-label="What Nagi found out">
      <MarkdownText
        class="rs-written"
        source={props.note.body}
        onOpenUrl={open}
        cite={lookup(numbers(), props.note.sources)}
        onCite={(id) => {
          const source = props.note.sources.find((s) => s.id === id);
          if (source) void show(source);
        }}
      />
      <footer>
        <Button icon="edit" onClick={props.onEdit}>
          Edit in the notebook
        </Button>
        <Show when={props.note.sources.length > 0}>
          <small>{many(props.note.sources.length, "passage")} cited</small>
        </Show>
      </footer>
    </article>
  );
}
