import { createSignal, type JSX, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import type { Field, Notebook, PageCard, PropValue } from "../../../lib/contracts";
import { onFlush } from "../../../lib/flush";
import { Popover, showToast } from "../../../ui";
import { DayPicker } from "./DayPicker";
import { setValue } from "./fields";
import { OptionPicker } from "./OptionPicker";
import { Tags } from "./Tags";
import { chosen, hasOptions, LONGEST_TEXT, numberFrom, read, sameValue, says } from "./values";

/** Where the keyboard goes after writing. */
export type After = "stay" | "away" | "next" | "back";

/** A line of text that is being written where it stands. Shared with the titles of pages. */
export function Line(props: {
  label: string;
  value: string;
  max: number;
  /** For a number. */
  short?: boolean;
  placeholder?: string;
  /** Returns false when it cannot be kept, or the end of saving it. */
  onKeep: (text: string) => false | Promise<void> | undefined;
  /** Returns true when the keyboard has been taken on to the next place already. */
  onClose: (then: After) => boolean;
}) {
  let input!: HTMLTextAreaElement;
  let was = props.value;
  let left = false;
  const keep = () => {
    const text = input.value.replace(/\s*\n\s*/g, " ").trim();
    if (left || text === was.trim()) return undefined;
    const kept = props.onKeep(text);
    if (kept !== false) was = text;
    return kept;
  };
  onMount(() => {
    input.focus();
    input.select();
    input.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  // The window can close, and a row can scroll away, while something is being written.
  onCleanup(onFlush(async () => void (await keep())));
  onCleanup(() => void keep());
  const close = (then: After) => {
    if (left) return false;
    left = true;
    return props.onClose(then);
  };
  return (
    <textarea
      ref={input}
      class="pp-line"
      rows={1}
      aria-label={props.label}
      inputMode={props.short ? "decimal" : undefined}
      data-short={props.short ? "" : undefined}
      placeholder={props.placeholder}
      maxLength={props.max}
      value={props.value}
      onBlur={() => {
        void keep();
        close("away");
      }}
      onKeyDown={(e) => {
        if (e.isComposing) return;
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          close("stay");
        } else if (e.key === "Enter" || e.key === "Tab") {
          const kept = keep() !== false;
          const taken = kept && close(e.key === "Enter" ? "stay" : e.shiftKey ? "back" : "next");
          if (e.key === "Enter" || !kept || taken) e.preventDefault();
        }
      }}
    />
  );
}

/** What a page has for one property, edited where it stands. */
export function Value(props: {
  book: Notebook;
  field: Field;
  card: Pick<PageCard, "id" | "props">;
  tabIndex?: number;
  /** What stands where there is no value. */
  empty?: string;
  /** Tab was pressed while writing. Without it the keyboard goes on by itself. */
  onTab?: (back: boolean) => void;
}) {
  const [open, setOpen] = createSignal(false);
  let box!: HTMLDivElement;
  const value = () => read(props.field, props.card.props[props.field.id]);
  const label = () => `${props.field.name}: ${says(props.field, value()) || "empty"}`;
  const keep = (next: PropValue | null) => {
    if (sameValue(value() ?? undefined, next ?? undefined)) return Promise.resolve();
    return setValue(props.book.workspaceId, props.card.id, props.field.id, next);
  };
  const focus = () => box?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  const close = (then: After = "stay") => {
    setOpen(false);
    if (then === "away") return false;
    // Tab goes on from here by itself, unless the place has its own order.
    if (then === "stay" || !props.onTab) focus();
    else props.onTab(then === "back");
    return then !== "stay" && !!props.onTab;
  };
  const write = (text: string) => {
    if (props.field.kind !== "number") return keep(text || null);
    const number = numberFrom(text);
    if (text && number === undefined) {
      showToast(`“${text.slice(0, 40)}” is not a number, so it was not kept.`, { error: true });
      return false;
    }
    return keep(number ?? null);
  };
  const written = () => props.field.kind === "text" || props.field.kind === "number";
  const Pop = (p: { children: JSX.Element }) => (
    <Popover anchor={box} align="start" label={props.field.name} onClose={() => void close()}>
      {p.children}
    </Popover>
  );

  return (
    <div class="pp-value" ref={box} data-kind={props.field.kind}>
      <Show
        when={props.field.kind !== "check"}
        fallback={
          <input
            type="checkbox"
            data-cell
            tabIndex={props.tabIndex}
            aria-label={props.field.name}
            checked={value() === true}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.click();
            }}
            onChange={async (e) => {
              const input = e.currentTarget;
              await keep(input.checked || null);
              // It was ticked by the hand, so a value that came back has to be shown by hand too.
              input.checked = value() === true;
            }}
          />
        }
      >
        <Show
          when={open() && written()}
          fallback={
            <button
              type="button"
              class="pp-show"
              data-cell
              tabIndex={props.tabIndex}
              aria-label={label()}
              aria-haspopup={written() ? undefined : "dialog"}
              aria-expanded={written() ? undefined : open()}
              onClick={() => setOpen(!open())}
            >
              <Show
                when={value() !== undefined}
                fallback={<span class="pp-none">{props.empty ?? ""}</span>}
              >
                <Show
                  when={hasOptions(props.field.kind)}
                  fallback={<span class="pp-words">{says(props.field, value())}</span>}
                >
                  <Tags options={chosen(props.field, value())} />
                </Show>
              </Show>
            </button>
          }
        >
          <Line
            label={props.field.name}
            value={value() === undefined ? "" : String(value())}
            max={LONGEST_TEXT}
            short={props.field.kind === "number"}
            onKeep={write}
            onClose={close}
          />
        </Show>
      </Show>
      <Switch>
        <Match when={open() && props.field.kind === "date"}>
          <Pop>
            <DayPicker
              label={props.field.name}
              value={value() as string | undefined}
              onPick={(day) => {
                void keep(day);
                close();
              }}
            />
          </Pop>
        </Match>
        <Match when={open() && hasOptions(props.field.kind)}>
          <Pop>
            <OptionPicker
              book={props.book}
              field={props.field}
              value={chosen(props.field, value()).map((o) => o.id)}
              onPick={(ids) =>
                void keep((props.field.kind === "choices" && ids.length ? ids : ids[0]) ?? null)
              }
              onClose={() => void close()}
            />
          </Pop>
        </Match>
      </Switch>
    </div>
  );
}
