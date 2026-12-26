/** Two soft notes, a fifth apart, for when someone at work needs the person. */
const NOTES = [
  { pitch: 587.33, at: 0 },
  { pitch: 880, at: 0.13 },
];
const LOUD = 0.07;
const LENGTH = 0.9;

export function chime(): void {
  if (typeof AudioContext !== "function") return;
  const sound = new AudioContext();
  // Only for as long as it sounds, so that nothing is kept awake for it.
  const close = () => void sound.close().catch(() => {});
  for (const { pitch, at } of NOTES) {
    const tone = sound.createOscillator();
    const level = sound.createGain();
    const start = sound.currentTime + 0.02 + at;
    tone.frequency.value = pitch;
    level.gain.setValueAtTime(0, start);
    level.gain.linearRampToValueAtTime(LOUD, start + 0.012);
    level.gain.exponentialRampToValueAtTime(0.0001, start + LENGTH);
    tone.connect(level).connect(sound.destination);
    tone.start(start);
    tone.stop(start + LENGTH);
  }
  setTimeout(close, (LENGTH + 0.4) * 1_000);
}
