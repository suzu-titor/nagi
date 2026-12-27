import { createSignal, For, Show } from "solid-js";
import { Button } from "../../ui";
import type { DiffLine, LineComment } from "./diff";

/** A note on one line or a range, kept until it is sent with the next message. */
export function DiffComments(props: {
  comments: LineComment[];
  draft: { path: string; side: "old" | "new"; from: number; to: number; quote: string } | null;
  onSave: (text: string) => void;
  onCancel: () => void;
  onRemove: (id: string) => void;
  onSend: () => void;
}) {
  const [text, setText] = createSignal("");
  return (
    <div class="diff-comments">
      <Show when={props.draft}>
        {(d) => (
          <form
            class="diff-comment-form"
            onSubmit={(e) => {
              e.preventDefault();
              const said = text().trim();
              if (!said) return;
              props.onSave(said);
              setText("");
            }}
          >
            <p>
              Comment on {d().path}{" "}
              {d().from === d().to ? `line ${d().from}` : `lines ${d().from} to ${d().to}`}
            </p>
            <textarea
              aria-label="Comment"
              value={text()}
              onInput={(e) => setText(e.currentTarget.value)}
              autofocus
            />
            <div class="diff-comment-actions">
              <Button kind="quiet" type="button" onClick={props.onCancel}>
                Cancel
              </Button>
              <Button kind="primary" type="submit">
                Keep comment
              </Button>
            </div>
          </form>
        )}
      </Show>
      <Show when={props.comments.length > 0}>
        <ul aria-label="Comments on this change">
          <For each={props.comments}>
            {(c) => (
              <li>
                <span>
                  {c.path}:{c.from}
                  {c.to !== c.from ? `-${c.to}` : ""} {c.text}
                </span>
                <Button kind="quiet" data-size="small" onClick={() => props.onRemove(c.id)}>
                  Remove
                </Button>
              </li>
            )}
          </For>
        </ul>
        <Button kind="primary" onClick={props.onSend}>
          Add comments to the message
        </Button>
      </Show>
    </div>
  );
}

export function pickLine(
  path: string,
  line: DiffLine,
  shift: boolean,
  prev: { path: string; side: "old" | "new"; from: number; to: number; quote: string } | null,
) {
  const side: "old" | "new" = line.newLine !== null ? "new" : "old";
  const n = (side === "new" ? line.newLine : line.oldLine) ?? 0;
  if (shift && prev && prev.path === path && prev.side === side) {
    return {
      path,
      side,
      from: Math.min(prev.from, n),
      to: Math.max(prev.to, n),
      quote: `${prev.quote}\n${line.text}`,
    };
  }
  return { path, side, from: n, to: n, quote: line.text };
}
