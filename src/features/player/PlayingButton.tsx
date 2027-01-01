/** In the bar over Build, which has no sidebar of Nagi's with the player in it. */
import { createEffect, createSignal, Show } from "solid-js";
import { IconButton, Popover } from "../../ui";
import { isOnScreen } from "../browser/on-screen";
import type { ShellActions } from "../shell/types";
import { Player } from "./Player";
import { now } from "./state";

export function PlayingButton(props: { actions: ShellActions; onSelectTab: (id: string) => void }) {
  let anchor!: HTMLSpanElement;
  const [open, setOpen] = createSignal(false);
  const away = () => {
    const playing = now();
    return playing && !isOnScreen(playing.page.id) ? playing : null;
  };
  // The next one that plays brings back the button, and not the card as well.
  createEffect(() => {
    if (!away()) setOpen(false);
  });
  const title = () => away()?.media.title || away()?.page.title;
  return (
    <Show when={away()}>
      <span ref={anchor} class="mp-button">
        <IconButton
          icon="sound"
          label={title() ? `Now playing: ${title()}` : "Now playing"}
          aria-haspopup="dialog"
          aria-expanded={open()}
          pressed={open()}
          onClick={() => setOpen((v) => !v)}
        />
        <Show when={open()}>
          <Popover anchor={anchor} label="Now playing" onClose={() => setOpen(false)}>
            <Player
              actions={props.actions}
              onSelectTab={(id) => {
                setOpen(false);
                props.onSelectTab(id);
              }}
            />
          </Popover>
        </Show>
      </span>
    </Show>
  );
}
