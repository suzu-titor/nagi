import { fill } from "./fill";

/** What Whisper can be told to listen for, by the letters it uses. */
export const LANGUAGES = {
  auto: "Automatic",
  ar: "Arabic",
  zh: "Chinese",
  nl: "Dutch",
  en: "English",
  fr: "French",
  de: "German",
  hi: "Hindi",
  it: "Italian",
  ja: "Japanese",
  ko: "Korean",
  fa: "Persian",
  pl: "Polish",
  pt: "Portuguese",
  ru: "Russian",
  es: "Spanish",
  tr: "Turkish",
  uk: "Ukrainian",
};
export type SpokenLanguage = keyof typeof LANGUAGES;

export interface Dictation {
  /** Message boxes have a microphone. */
  on: boolean;
  language: SpokenLanguage;
}
export const DICTATION: Dictation = { on: true, language: "auto" };
export function normalizeDictation(saved: unknown): Dictation {
  const dictation = fill(DICTATION, saved);
  const known = Object.hasOwn(LANGUAGES, dictation.language);
  return { ...dictation, language: known ? dictation.language : DICTATION.language };
}
