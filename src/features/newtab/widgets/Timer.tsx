import { createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { Button, IconButton } from "../../../ui";
import {
  length,
  pauseTimer,
  remaining,
  resetTimer,
  restoreTimer,
  startTimer,
  switchPhase,
  timer,
} from "../timer";
import { pad } from "../words";

/** "25:00", rounded up so a second is shown until it has wholly passed. */
export function clockText(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${pad(seconds % 60)}`;
}

export function TimerWidget() {
  onMount(() => void restoreTimer());
  const [now, setNow] = createSignal(Date.now());
  const running = () => timer.value().endsAt !== null;
  createEffect(() => {
    if (!running()) return;
    setNow(Date.now());
    const beat = setInterval(() => setNow(Date.now()), 250);
    onCleanup(() => clearInterval(beat));
  });
  const left = () => remaining(timer.value(), now());
  const passed = () => 1 - left() / length(timer.value().phase);
  const phase = () => (timer.value().phase === "focus" ? "Focus" : "Break");

  return (
    <div class="nt-timer">
      <p class="nt-phase">{phase()}</p>
      <p class="nt-left" role="timer" aria-label={`${phase()} time left`}>
        {clockText(left())}
      </p>
      <div class="nt-day-line" aria-hidden="true">
        <i style={{ width: `${Math.min(1, Math.max(0, passed())) * 100}%` }} />
      </div>
      <div class="nt-controls">
        <Button
          disabled={!timer.loaded()}
          onClick={() => (running() ? pauseTimer() : startTimer())}
        >
          {running() ? "Pause" : "Start"}
        </Button>
        <IconButton
          icon="reload"
          label="Start this one again"
          disabled={!timer.loaded()}
          onClick={resetTimer}
        />
        <IconButton
          icon="forward"
          label={timer.value().phase === "focus" ? "Skip to the break" : "Skip to focus"}
          disabled={!timer.loaded()}
          onClick={switchPhase}
        />
      </div>
    </div>
  );
}
