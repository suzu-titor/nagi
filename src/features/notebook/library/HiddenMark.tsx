/** The quiet sign of a notebook that no assistant is given anything of. */
import { Show } from "solid-js";
import type { Notebook } from "../../../lib/contracts";
import { Icon } from "../../../ui";

export const HiddenMark = (props: { book: Pick<Notebook, "hiddenFromAi"> }) => (
  <Show when={props.book.hiddenFromAi}>
    <span class="lib-unseen" role="img" aria-label="Hidden from AI" title="Hidden from AI">
      <Icon name="unseen" size={13} />
    </span>
  </Show>
);
