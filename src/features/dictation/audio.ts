import processor from "./pcm.js?url&no-inline";

// Keep the beginning of a word and prefer a pause to cutting through it.
export function phrases(emit: (audio: number[]) => void, level: (value: number) => void) {
  let frames: number[] = [];
  let voiced = 0;
  let quiet = 0;
  function flush() {
    if (voiced >= 2) emit(frames);
    frames = [];
    voiced = quiet = 0;
  }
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
    if ((quiet >= 9 && voiced) || frames.length >= 16000 * 8) flush();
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
