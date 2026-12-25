/**
 * The focus timer. It runs here, not in its widget, so it carries on while the new
 * tab page is closed, and its end is kept as a time of day so it survives a restart.
 */
import { field } from "../../lib/prefs/fill";
import { showToast } from "../../ui";
import { kept } from "./kept";
import { widgetOf } from "./model";

export type Phase = "focus" | "break";
export interface Timer {
  phase: Phase;
  /** When a running phase ends, in milliseconds since 1970. */
  endsAt: number | null;
  /** What is left of a paused phase. Null is all of it. */
  left: number | null;
}
const FRESH: Timer = { phase: "focus", endsAt: null, left: null };

const number = (v: unknown): number | null => (typeof v === "number" && v > 0 ? v : null);
export const repairTimer = (saved: unknown): Timer => ({
  phase: field(saved, "phase") === "break" ? "break" : "focus",
  endsAt: number(field(saved, "endsAt")),
  left: number(field(saved, "left")),
});

export const timer = kept<Timer>("timer", FRESH, repairTimer);

export interface TimerOptions {
  focus: number;
  rest: number;
  sound: boolean;
}
export function timerOptions(raw: Record<string, unknown> = {}): TimerOptions {
  const minutes = (v: unknown, base: number) =>
    typeof v === "number" && v >= 1 && v <= 180 ? Math.round(v) : base;
  return { focus: minutes(raw.focus, 25), rest: minutes(raw.rest, 5), sound: raw.sound === true };
}
const chosen = () => timerOptions(widgetOf("timer")?.options);

export const length = (phase: Phase): number =>
  (phase === "focus" ? chosen().focus : chosen().rest) * 60_000;

export function remaining(state: Timer, now = Date.now()): number {
  if (state.endsAt !== null) return Math.max(0, state.endsAt - now);
  return state.left ?? length(state.phase);
}

let alarm: ReturnType<typeof setTimeout> | undefined;
let audio: AudioContext | undefined;

/** Two soft notes, made here rather than shipped as a file. */
function chime() {
  if (typeof AudioContext === "undefined") return;
  audio ??= new AudioContext();
  void audio.resume();
  [660, 880].forEach((pitch, i) => {
    const context = audio as AudioContext;
    const [tone, level] = [context.createOscillator(), context.createGain()];
    const start = context.currentTime + i * 0.22;
    tone.frequency.value = pitch;
    level.gain.setValueAtTime(0, start);
    level.gain.linearRampToValueAtTime(0.12, start + 0.03);
    level.gain.exponentialRampToValueAtTime(0.0001, start + 1.1);
    tone.connect(level).connect(context.destination);
    tone.start(start);
    tone.stop(start + 1.2);
  });
}

function finish() {
  const done = timer.value().phase;
  timer.set({ phase: done === "focus" ? "break" : "focus", endsAt: null, left: null }, 0);
  showToast(done === "focus" ? "Focus time is over. Take a break." : "The break is over.");
  if (chosen().sound) chime();
}

function arm() {
  clearTimeout(alarm);
  const { endsAt } = timer.value();
  if (endsAt !== null) alarm = setTimeout(finish, Math.max(0, endsAt - Date.now()));
}

export async function restoreTimer(): Promise<void> {
  const first = !timer.loaded();
  await timer.load();
  if (first) arm();
}

export function startTimer(): void {
  const state = timer.value();
  // Made during the click, or the browser would not let it sound later.
  if (chosen().sound && typeof AudioContext !== "undefined") audio ??= new AudioContext();
  timer.set({ ...state, endsAt: Date.now() + remaining(state), left: null }, 0);
  arm();
}
export function pauseTimer(): void {
  timer.set({ ...timer.value(), endsAt: null, left: remaining(timer.value()) || null }, 0);
  arm();
}
export function resetTimer(): void {
  timer.set({ ...timer.value(), endsAt: null, left: null }, 0);
  arm();
}
export function switchPhase(): void {
  timer.set(
    { phase: timer.value().phase === "focus" ? "break" : "focus", endsAt: null, left: null },
    0,
  );
  arm();
}
