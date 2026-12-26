import processor from "./pcm.js?url&no-inline";

const RATE = 16_000;

/**
 * Cuts sound into phrases, at a pause where there is one, and leaves silence out. The quarter
 * of a second before a phrase stays, so that the first word is whole.
 */
export function phrases(emit: (audio: number[]) => void, level: (value: number) => void) {
  let frames: number[] = [];
  let voiced = 0;
  let quiet = 0;
  function flush() {
    if (voiced >= 2) emit(frames);
    frames = [];
    voiced = quiet = 0;
  }
  /** Takes 64 ms of sound. */
  function push(block: Int16Array) {
    let power = 0;
    for (const sample of block) power += sample * sample;
    const rms = Math.sqrt(power / block.length) / 32768;
    level(Math.min(1, rms * 14));
    if (rms > 0.008) {
      voiced++;
      quiet = 0;
    } else quiet++;
    frames.push(...block);
    if (!voiced && frames.length > 4096) frames.splice(0, block.length);
    // Half a second of quiet ends a phrase. A long one takes the next breath, and then any place.
    const pause = frames.length > RATE * 5 ? 2 : 9;
    if ((quiet >= pause && voiced) || frames.length >= RATE * 8) flush();
  }
  return { push, flush };
}

export async function capture(
  signal: AbortSignal,
  push: (audio: Int16Array) => void,
  lost: () => void,
) {
  if (!navigator.mediaDevices?.getUserMedia) throw new DOMException("", "NotFoundError");
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, sampleRate: 16000, noiseSuppression: true },
  });
  let context: AudioContext | undefined;
  const release = () => {
    for (const track of stream.getTracks()) track.stop();
    void context?.close();
  };
  if (signal.aborted) return release();
  signal.addEventListener("abort", release, { once: true });
  stream.getAudioTracks()[0]?.addEventListener("ended", lost, { signal });
  context = new AudioContext({ sampleRate: 16000 });
  await context.audioWorklet.addModule(processor);
  if (signal.aborted) return;
  const node = new AudioWorkletNode(context, "nagi-microphone", {
    channelCount: 1,
    channelCountMode: "explicit",
  });
  node.port.onmessage = (event) => {
    if (!signal.aborted) push(event.data);
  };
  node.onprocessorerror = lost;
  context.createMediaStreamSource(stream).connect(node).connect(context.destination);
  await context.resume();
}
