import { createEffect, createSignal, onCleanup, Show, untrack } from "solid-js";
import { tabs, workspace, workspaces } from "../../lib/app-state";
import { IconButton, leave, play } from "../../ui";
import { isOnScreen } from "../browser/on-screen";
import { attempt } from "../shell/data";
import { SiteMark } from "../shell/SiteDialog";
import { siteName } from "../shell/sites";
import { setSound, silent, volumeOf } from "../shell/tab-sound";
import type { ShellActions } from "../shell/types";
import { clock, dismiss, now, placeOf, press, refresh, seek, setMuted } from "./state";
import "./player.css";

/** How often the page is asked while it plays. Between that the time goes on by itself. */
const ASK_MS = 1000;
const TICK_MS = 250;
/** Seconds for an arrow key, as in the players of most sites. */
const STEP = 5;
const AWAY = { opacity: 0, transform: "translateY(8px)" };

/**
 * What a tab plays while the person is somewhere else in Nagi. On the page itself its own
 * controls are in sight, so the card stays away there.
 */
export function Player(props: { actions: ShellActions; onSelectTab: (id: string) => void }) {
  const away = () => {
    const playing = now();
    return playing && !isOnScreen(playing.page.id) ? playing : null;
  };
  return (
    <Show when={away()}>
      <Card
        actions={props.actions}
        onSelectTab={props.onSelectTab}
        // When the place it stands in goes, it goes with that and not by itself.
        alone={() => !untrack(away)}
      />
    </Show>
  );
}

function Card(props: {
  actions: ShellActions;
  onSelectTab: (id: string) => void;
  alone: () => boolean;
}) {
  // The last one stays while the card leaves.
  const [shown, setShown] = createSignal(now());
  createEffect(() => {
    const next = now();
    if (next) setShown(next);
  });
  const media = () => shown()?.media;
  const page = () => shown()?.page;
  const site = () => siteName(page()?.url ?? "");
  const title = () => media()?.title || page()?.title || site();
  const tab = () => tabs.find((t) => t.id === page()?.id);
  const quiet = () => {
    const mine = tab();
    return !!mine && silent(mine);
  };

  const [time, setTime] = createSignal(Date.now());
  /** Where the hand holds the bar. */
  const [held, setHeld] = createSignal<number | null>(null);
  const at = () => {
    const playing = shown();
    return held() ?? (playing ? placeOf(playing, time()) : 0);
  };
  createEffect(() => {
    if (!media()?.playing) return;
    const tick = setInterval(() => setTime(Date.now()), TICK_MS);
    const ask = setInterval(() => {
      if (document.visibilityState === "visible" && held() === null) void refresh();
    }, ASK_MS);
    onCleanup(() => {
      clearInterval(tick);
      clearInterval(ask);
    });
  });

  const go = () => {
    const [id, home] = [page()?.id, media()?.workspaceId];
    if (!id) return;
    void attempt("Couldn't open that tab", async () => {
      const there = workspaces().find((w) => w.id === home);
      if (there && there.id !== workspace()?.id) await props.actions.openWorkspace(there);
      props.onSelectTab(id);
    });
  };

  let card!: HTMLElement;
  onCleanup(() => props.alone() && leave(card, AWAY));
  return (
    <section
      ref={(el) => {
        card = el;
        queueMicrotask(() => play(el, [AWAY, { opacity: 1, transform: "none" }], "--t-side"));
      }}
      class="mp"
      aria-label="Now playing"
      data-region="player"
    >
      <div class="mp-head">
        <button type="button" class="mp-what" title={`Go to ${title()}`} onClick={go}>
          <span class="mp-title" dir="auto">
            {title()}
          </span>
          <span class="mp-by" dir="auto">
            {media()?.artist || site()}
          </span>
        </button>
        <Show when={media()?.floats}>
          <IconButton
            icon="float"
            size={15}
            label={media()?.floating ? "Put the video back" : "Float the video over other windows"}
            pressed={media()?.floating}
            onClick={() => void press("float")}
          />
        </Show>
        <IconButton icon="close" size={14} label="Stop playing" onClick={() => void dismiss()} />
      </div>
      <Show
        when={media()?.length}
        fallback={
          <p class="mp-line">
            <span>Live</span>
          </p>
        }
      >
        {(length) => (
          <div class="mp-line">
            <span>{clock(at())}</span>
            <input
              type="range"
              min="0"
              max={length()}
              step="1"
              value={at()}
              aria-label="Position"
              aria-valuetext={`${clock(at())} of ${clock(length())}`}
              style={{ "--at": `${(at() / length()) * 100}%` }}
              onInput={(e) => setHeld(e.currentTarget.valueAsNumber)}
              onChange={(e) => {
                void seek(e.currentTarget.valueAsNumber);
                setHeld(null);
              }}
              onKeyDown={(e) => {
                const by = { ArrowLeft: -STEP, ArrowRight: STEP }[e.key];
                if (!by) return;
                e.preventDefault();
                void seek(Math.min(length(), Math.max(0, at() + by)));
              }}
            />
            <span>{clock(length())}</span>
          </div>
        )}
      </Show>
      <div class="mp-keys">
        <span class="mp-site">
          <SiteMark url={page()?.url ?? ""} title={title()} icon={page()?.favicon} />
        </span>
        <IconButton
          icon="previous"
          filled
          label="Previous"
          disabled={!media()?.previous}
          onClick={() => void press("previous")}
        />
        <IconButton
          class="mp-play"
          icon={media()?.playing ? "pause" : "play"}
          filled
          label={media()?.playing ? "Pause" : "Play"}
          onClick={() => void press(media()?.playing ? "pause" : "play")}
        />
        <IconButton
          icon="next"
          filled
          label="Next"
          disabled={!media()?.next}
          onClick={() => void press("next")}
        />
        <Show when={tab()} fallback={<span class="mp-site" />}>
          {(mine) => (
            <div class="mp-sound">
              <input
                type="range"
                min="0"
                max="100"
                step="5"
                value={mine().muted ? 0 : volumeOf(mine())}
                aria-label="Volume"
                aria-valuetext={`${mine().muted ? 0 : volumeOf(mine())}%`}
                style={{ "--at": `${mine().muted ? 0 : volumeOf(mine())}%` }}
                onInput={(e) => {
                  const volume = e.currentTarget.valueAsNumber;
                  setSound(mine().id, { volume, muted: false }, props.actions);
                }}
              />
              <IconButton
                icon={quiet() ? "muted" : "sound"}
                label={quiet() ? "Unmute" : "Mute"}
                onClick={() => void setMuted(!quiet())}
              />
            </div>
          )}
        </Show>
      </div>
    </section>
  );
}
