/** What a value is, by the kind of its property. Pure, so that a table of pages stays quick. */
import type { Choice, CoverColor, Field, FieldKind, PropValue } from "../../../lib/contracts";
import { dayFrom, dayKey } from "../linked";

export const MOST_FIELDS = 24;
export const MOST_OPTIONS = 60;
export const LONGEST_NAME = 80;
export const LONGEST_TEXT = 2_000;

export const KINDS: { value: FieldKind; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "date", label: "Date" },
  { value: "check", label: "Checkbox" },
  { value: "choice", label: "One choice" },
  { value: "choices", label: "Several choices" },
];
export const hasOptions = (kind: FieldKind) => kind === "choice" || kind === "choices";

/** The colours new options take in turn. Blue is there to be chosen, never given. */
const GIVEN: CoverColor[] = ["slate", "amber", "green", "rose", "violet", "teal", "sand"];
export function nextColor(options: readonly Choice[]): CoverColor {
  const times = (color: CoverColor) => options.filter((o) => o.color === color).length;
  return GIVEN.reduce((best, color) => (times(color) < times(best) ? color : best));
}

/** A number as people write it: `12`, `-3.5`, `3,5` or `1,200`. */
export function numberFrom(text: string): number | undefined {
  const written = text.replace(/[\s\u00a0\u202f]/g, "");
  const plain = /^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(written)
    ? written.replaceAll(",", "")
    : written.replace(/^([-+]?\d+),(\d+)$/, "$1.$2");
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(plain)) return undefined;
  const number = Number(plain);
  return Number.isFinite(number) ? number : undefined;
}

export function isDay(text: string): boolean {
  const day = dayFrom(text);
  return !!day && dayKey(day) === text;
}

const byId = (field: Field, id: string) => field.options.find((o) => o.id === id);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
export const byName = (options: readonly Choice[], name: string) =>
  options.find((o) => same(o.name, name));

function wordsOf(field: Field, raw: PropValue): string {
  if (Array.isArray(raw)) return raw.flatMap((id) => byId(field, id)?.name ?? []).join(", ");
  if (typeof raw === "boolean") return raw ? "Yes" : "";
  return typeof raw === "string" ? (byId(field, raw)?.name ?? raw) : String(raw);
}

function idsOf(field: Field, raw: PropValue): string[] {
  const id = (text: string) => (byId(field, text) ?? byName(field.options, text))?.id;
  if (Array.isArray(raw)) return raw.flatMap((v) => id(v) ?? []);
  const words = wordsOf(field, raw);
  const whole = id(typeof raw === "string" ? raw : words);
  return whole ? [whole] : [...new Set(words.split(",").flatMap((part) => id(part) ?? []))];
}

/**
 * A saved value as its property has it now, or nothing when it does not fit. This is also
 * how a value goes along when the kind of its property is changed.
 */
export function read(field: Field, raw: PropValue | undefined): PropValue | undefined {
  if (raw === undefined || raw === "") return undefined;
  switch (field.kind) {
    case "text":
      return wordsOf(field, raw) || undefined;
    case "number":
      if (typeof raw === "boolean") return raw ? 1 : undefined;
      return typeof raw === "number" ? raw : numberFrom(wordsOf(field, raw));
    case "date":
      return typeof raw === "string" && isDay(raw) ? raw : undefined;
    case "check":
      return raw === true || /^(yes|true|on|x|[1-9]\d*)$/i.test(wordsOf(field, raw)) || undefined;
    case "choice":
      return idsOf(field, raw)[0];
    case "choices": {
      const ids = idsOf(field, raw);
      return ids.length ? ids : undefined;
    }
  }
}

export const convert = (from: Field, to: Field, raw: PropValue | undefined) =>
  read(to, read(from, raw));

/** The property with an option for each different text that has none, as far as they fit. */
export function withOptionsFrom(field: Field, from: Field, raws: PropValue[], id: () => string) {
  if (!hasOptions(field.kind) || hasOptions(from.kind)) return field;
  const options = [...field.options];
  for (const raw of raws) {
    const value = read(from, raw);
    if (value === undefined) continue;
    const words = wordsOf(from, value);
    for (const part of field.kind === "choices" ? words.split(",") : [words]) {
      const name = part.trim();
      if (!name || [...name].length > LONGEST_NAME || byName(options, name)) continue;
      if (options.length < MOST_OPTIONS)
        options.push({ id: id(), name, color: nextColor(options) });
    }
  }
  return { ...field, options };
}

export function shortDay(key: string, now = new Date()): string {
  const year = key.startsWith(String(now.getFullYear())) ? undefined : "numeric";
  const day = dayFrom(key);
  return day?.toLocaleDateString([], { day: "numeric", month: "short", year }) ?? "";
}

/** A value in words, as it is shown and looked for. Empty when there is none. */
export function says(field: Field, value: PropValue | undefined): string {
  if (value === undefined) return "";
  return field.kind === "date" ? shortDay(String(value)) : wordsOf(field, value);
}

/** The options a page has, in the order they were picked. */
export const chosen = (field: Field, value: PropValue | undefined): Choice[] =>
  (Array.isArray(value) ? value : value === undefined ? [] : [String(value)]).flatMap(
    (id) => byId(field, id) ?? [],
  );

export const sameValue = (a: PropValue | undefined, b: PropValue | undefined) =>
  a === b || (Array.isArray(a) && Array.isArray(b) && a.join() === b.join());
