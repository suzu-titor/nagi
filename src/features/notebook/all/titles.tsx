/** Names of pages, written where they stand in a table or on a board. */
import { createSignal } from "solid-js";
import type { PageCard } from "../../../lib/contracts";
import type { MenuItem } from "../../../ui";
import { setCards } from "../cards";
import { MAX_TITLE_CHARS } from "../limits";
import { pageMenu } from "../page-menu";
import { editPage, pages } from "../pages";
import { type After, Line } from "../props/Value";

/** The page whose name is being written, and the one that was last given another. */
export const [naming, setNaming] = createSignal<string | null>(null);
export const [renamed, setRenamed] = createSignal<string | null>(null);

export function TitleLine(props: { card: PageCard; onClose: (then: After) => boolean }) {
  const { id } = props.card;
  return (
    <Line
      label="Page title"
      value={props.card.title}
      max={MAX_TITLE_CHARS}
      placeholder="Untitled"
      onKeep={(title) => {
        const page = pages.find((p) => p.id === id);
        if (!page) return false;
        editPage(page, { title });
        setCards((c) => c.id === id, "title", title);
        setRenamed(id);
        return undefined;
      }}
      onClose={(then) => {
        if (naming() === id) setNaming(null);
        return props.onClose(then);
      }}
    />
  );
}

/** Places in the notebook's own list, which a sorted table or a board does not show. */
const inList = (item: MenuItem) =>
  typeof item === "object" && "label" in item && /^Move (up|down)$/.test(item.label);

/** What can be done with a page here. `more` comes after opening and renaming. */
export function cardMenu(
  card: PageCard,
  onOpen: (id: string) => void,
  more: MenuItem[] = [],
): MenuItem[] {
  const page = pages.find((p) => p.id === card.id);
  // A line whose rows were all taken out goes with them.
  const rest = (page ? pageMenu(page) : [])
    .filter((item) => !inList(item))
    .filter((item, i, all) => item !== "separator" || (i > 0 && all[i - 1] !== "separator"));
  return [
    { label: "Open", icon: "file", onSelect: () => onOpen(card.id) },
    { label: "Rename", icon: "edit", hint: "F2", onSelect: () => setNaming(card.id) },
    ...more,
    ...(rest.length ? ["separator" as const, ...rest] : []),
  ];
}
