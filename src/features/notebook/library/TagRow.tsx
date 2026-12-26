import {
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { Icon, openMenu } from "../../../ui";
import { allTags, cards, hasTag, setShownTag, shownTag } from "../cards";
import { count } from "./dates";

/** More than these are only in the menu. */
const MOST = 12;

/** The tags of the project in one quiet line, the most used first. One of them can be chosen. */
export function TagRow() {
  let line!: HTMLUListElement;
  const [fits, setFits] = createSignal(MOST);
  const tags = createMemo(() => allTags().map((t) => t.name));
  const same = (a: string, b: string | null) => a.toLowerCase() === b?.toLowerCase();
  /** The chosen one is always in sight. It goes first when it would not fit where it is. */
  const [front, setFront] = createSignal(false);
  createComputed(on(shownTag, () => setFront(false)));
  const row = createMemo(() => {
    const chosen = shownTag();
    const first = tags().slice(0, MOST);
    if (!chosen || (!front() && first.some((t) => same(t, chosen)))) return first;
    return [chosen, ...first.filter((t) => !same(t, chosen))].slice(0, MOST);
  });
  const rest = () => tags().filter((t) => !row().slice(0, fits()).includes(t));
  const choose = (name: string) => {
    setShownTag(same(name, shownTag()) ? null : name);
    // One that goes back to its place, or away, leaves the keyboard in the row.
    if (document.activeElement === document.body) line.querySelector("button")?.focus();
  };
  const pages = (name: string) => cards.filter((c) => !c.template && hasTag(c, name)).length;

  // What does not fit goes on to a second line, which is cut off and cannot be reached.
  const measure = () => {
    const all = [...line.children] as HTMLElement[];
    const many = Math.max(all.filter((li) => li.offsetTop === all[0]?.offsetTop).length, 1);
    setFits(many);
    if (row().findIndex((t) => same(t, shownTag())) >= many) setFront(true);
  };
  onMount(() => {
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(line);
    onCleanup(() => sizes.disconnect());
    void document.fonts?.ready.then(measure);
  });
  createEffect(on(row, measure, { defer: true }));

  return (
    <div class="lib-tags">
      <ul ref={line} aria-label="Tags">
        <For each={row()}>
          {(name, at) => (
            <li inert={at() >= fits()}>
              <button
                type="button"
                class="lib-tag"
                aria-pressed={same(name, shownTag())}
                title={same(name, shownTag()) ? "Show all notebooks" : `Pages with #${name}`}
                onClick={() => choose(name)}
              >
                <span>#{name}</span>
                <Show when={same(name, shownTag())}>
                  <Icon name="close" size={11} />
                </Show>
              </button>
            </li>
          )}
        </For>
      </ul>
      <Show when={rest().length > 0}>
        <button
          type="button"
          class="lib-tag"
          aria-haspopup="menu"
          aria-label="More tags"
          onClick={(e) =>
            openMenu(
              e.currentTarget,
              "More tags",
              rest().map((name) => ({
                label: `#${name}`,
                hint: count(pages(name)),
                onSelect: () => setShownTag(name),
              })),
              "end",
            )
          }
        >
          More
        </button>
      </Show>
    </div>
  );
}
