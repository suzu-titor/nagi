import { createSignal, For, Show } from "solid-js";
import type { Space } from "../../lib/commands/spaces";
import { Button, Dialog, IconButton } from "../../ui";
import { attempt } from "../shell/data";
import { archiveMode, bringBack, type Opens, removeMode, stays } from "./manage";
import { SpaceMark } from "./SpaceTiles";
import {
  allSpaces,
  countIn,
  orderModes,
  setArranging,
  setEditing,
  setErasing,
  spaces,
  stepped,
} from "./state";

const DAY = 24 * 60 * 60 * 1000;
const KEPT_DAYS = 30;
/** How long a removed mode is still there. */
export function daysLeft(removedAt: number, now = Date.now()): string {
  const days = Math.max(0, Math.ceil((removedAt + KEPT_DAYS * DAY - now) / DAY));
  return days === 0 ? "Deleted soon" : `Deleted in ${days} ${days === 1 ? "day" : "days"}`;
}

/** Every mode in one place: their order, and the ones that were put away. */
export function Arrange(props: { actions: Opens }) {
  let list!: HTMLUListElement;
  const [said, setSaid] = createSignal("");
  const ids = () => spaces().map((s) => s.id);
  const move = (space: Space, by: 1 | -1) => {
    const next = stepped(ids(), space.id, by);
    if (!next) return;
    const way = by < 0 ? "Move up" : "Move down";
    void attempt("Couldn't save that order", () => orderModes(next));
    setSaid(`${space.name} is number ${next.indexOf(space.id) + 1} of ${next.length}`);
    // The row is drawn anew, or its button has nowhere further to go.
    queueMicrotask(() => {
      const row = list.children[next.indexOf(space.id)];
      const buttons = [...(row?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
      const same = buttons.find((b) => b.ariaLabel?.startsWith(way) && !b.disabled);
      (same ?? buttons.find((b) => !b.disabled))?.focus();
    });
  };
  const archived = () => allSpaces().filter((s) => s.archivedAt !== null && s.removedAt === null);
  const removed = () => allSpaces().filter((s) => s.removedAt !== null);

  const Name = (p: { space: Space; about: string }) => (
    <>
      <SpaceMark space={p.space} />
      <span class="sp-row-name" dir="auto">
        {p.space.name}
      </span>
      <span class="sp-row-about">{p.about}</span>
    </>
  );
  return (
    <Dialog open title="Arrange modes" onClose={() => setArranging(false)}>
      <div class="sp-arrange">
        <ul ref={list} aria-label="Modes">
          <For each={spaces()}>
            {(space, i) => (
              <li>
                <Name space={space} about={countIn(space)} />
                <IconButton
                  icon="up"
                  label={`Move up ${space.name}`}
                  disabled={i() === 0}
                  onClick={() => move(space, -1)}
                />
                <IconButton
                  icon="down"
                  label={`Move down ${space.name}`}
                  disabled={i() === spaces().length - 1}
                  onClick={() => move(space, 1)}
                />
                <IconButton
                  icon="edit"
                  label={`Name and look of ${space.name}`}
                  onClick={() => setEditing({ mode: space })}
                />
                <Show when={!stays(space)} fallback={<span class="sp-row-gap" />}>
                  <IconButton
                    icon="archive"
                    label={`Archive ${space.name}`}
                    onClick={() => void archiveMode(space, props.actions)}
                  />
                  <IconButton
                    icon="trash"
                    label={`Remove ${space.name}`}
                    onClick={() => void removeMode(space, props.actions)}
                  />
                </Show>
              </li>
            )}
          </For>
        </ul>
        <Button kind="quiet" icon="plus" onClick={() => setEditing("new")}>
          New mode…
        </Button>
        <Show when={archived().length > 0}>
          <h3>Archived</h3>
          <ul aria-label="Archived modes">
            <For each={archived()}>
              {(space) => (
                <li>
                  <Name space={space} about={countIn(space)} />
                  <Button data-size="small" onClick={() => void bringBack(space)}>
                    Bring back
                  </Button>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={removed().length > 0}>
          <h3>Removed</h3>
          <ul aria-label="Removed modes">
            <For each={removed()}>
              {(space) => (
                <li>
                  <Name space={space} about={daysLeft(space.removedAt ?? 0)} />
                  <Button data-size="small" onClick={() => void bringBack(space)}>
                    Bring back
                  </Button>
                  <IconButton
                    icon="trash"
                    label={`Delete ${space.name} now`}
                    onClick={() => setErasing(space)}
                  />
                </li>
              )}
            </For>
          </ul>
        </Show>
        <p class="ui-hidden" role="status">
          {said()}
        </p>
      </div>
    </Dialog>
  );
}
