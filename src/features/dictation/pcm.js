// Runs on the audio thread. The output stays silent.
class Microphone extends AudioWorkletProcessor {
  buffer = new Int16Array(1024);
  at = 0;

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (const sample of channel) {
      this.buffer[this.at++] = Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
      if (this.at === this.buffer.length) {
        this.port.postMessage(this.buffer);
        this.at = 0;
      }
    }
    return true;
  }
}
registerProcessor("nagi-microphone", Microphone);
