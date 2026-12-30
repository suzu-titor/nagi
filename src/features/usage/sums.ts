/** Adds up what Nagi's messages used, and puts it into words. */
import type { UsageCount } from "../../lib/commands/usage";

export type Measure = "messages" | "tokens" | "took";
export interface Sum {
  messages: number;
  /** Read anew and written. */
  tokens: number;
  input: number;
  output: number;
  cached: number;
  unknown: number;
  took: number;
}
export interface Part extends Sum {
  key: string;
  name: string;
}

const nothing = (): Sum => ({
  ...{ messages: 0, tokens: 0, input: 0, output: 0, cached: 0, unknown: 0, took: 0 },
});
export function add(rows: readonly UsageCount[]): Sum {
  const sum = nothing();
  for (const r of rows) {
    sum.messages += r.messages;
    sum.tokens += r.input + r.output;
    sum.input += r.input;
    sum.output += r.output;
    sum.cached += r.cached;
    sum.unknown += r.unknown;
    sum.took += r.took;
  }
  return sum;
}

function groupBy(rows: readonly UsageCount[], key: (row: UsageCount) => string) {
  const groups = new Map<string, UsageCount[]>();
  for (const r of rows) {
    const k = key(r);
    const own = groups.get(k);
    if (own) own.push(r);
    else groups.set(k, [r]);
  }
  return groups;
}

/** The sums by something, largest first. */
export function by(
  rows: readonly UsageCount[],
  key: (row: UsageCount) => string,
  name: (row: UsageCount) => string,
  measure: Measure,
): Part[] {
  const groups = groupBy(rows, key);
  return [...groups]
    .map(([k, own]) => ({ key: k, name: name(own[0] as UsageCount), ...add(own) }))
    .sort((a, b) => b[measure] - a[measure] || a.name.localeCompare(b.name));
}

const two = (n: number) => String(n).padStart(2, "0");
const dayOf = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
/** Every day of the range, also those without anything. */
export function daily(rows: readonly UsageCount[], days: number, now = Date.now()): Part[] {
  const groups = groupBy(rows, (r) => r.day);
  return Array.from({ length: days }, (_, i) => {
    const date = new Date(now);
    date.setHours(12, 0, 0, 0);
    date.setDate(date.getDate() - (days - 1 - i));
    const key = dayOf(date);
    const name = date.toLocaleDateString([], { day: "numeric", month: "short" });
    return { key, name, ...add(groups.get(key) ?? []) };
  });
}

/** Round steps up to just above the largest value, with no more than four of them. */
export function steps(most: number, measure: Measure): number[] {
  if (most <= 0) return [0];
  const minute = 60_000;
  const nice =
    measure === "took"
      ? [1, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 7200].map((m) => m * minute)
      : Array.from({ length: 13 }, (_, i) => [1, 2, 5].map((n) => n * 10 ** i)).flat();
  const step = nice.find((n) => n * 4 >= most) ?? most / 4;
  return Array.from({ length: Math.ceil(most / step) + 1 }, (_, i) => i * step);
}

export function time(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes === 0) return ms > 0 ? "under 1 min" : "0 min";
  const [h, m] = [Math.floor(minutes / 60), minutes % 60];
  if (h === 0) return `${m} min`;
  return m === 0 || h >= 100 ? `${h} h` : `${h} h ${m} min`;
}
const short = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat("en");
export const count = (n: number) => (n < 10_000 ? full.format(n) : short.format(n));
export const shown = (n: number, measure: Measure) => (measure === "took" ? time(n) : count(n));
