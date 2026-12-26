/** Speech to text on this PC. */

export interface DictationCommands {
  /** Whether the speech model is on this PC. */
  dictation_model: [undefined, boolean];
  /** Fetches the model. `id` is any number above 0, for calling this download off. */
  dictation_download: [{ id: number }, null];
  dictation_cancel: [{ id: number }, null];
  dictation_delete: [undefined, null];
  /** The words in up to twelve seconds of sound, 16 kHz and one channel. Empty for silence. */
  dictation_text: [{ audio: number[]; language: string }, string];
}

export interface DictationEvents {
  /** How much of the model is here, in percent. */
  "dictation:progress": number;
}
