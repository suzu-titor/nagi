/** Size limits shared by keep, drag, drop and prompt assembly. */
export const MAX_TITLE_CHARS = 500;
export const MAX_BODY_CHARS = 1_000_000;
export const MAX_ATTACHMENT_CHARS = 1_000_000;
export const MAX_ATTACHMENTS = 20;
export const MAX_SOURCE_URL_CHARS = 8_192;
export const MAX_SOURCE_TITLE_CHARS = 500;
export const MAX_DROP_BYTES = 4_000_000;
export const AUTOSAVE_DELAY_MS = 400;
export const AUTOSAVE_RETRY_MS = 1_500;

export function charCount(text: string): number {
  return [...text].length;
}
