/** Times and dates as the clock presets need them. */

const ONES = [
  ...["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"],
  ...["eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen"],
  ...["eighteen", "nineteen"],
];
const number = (n: number): string =>
  n < 20 ? (ONES[n] as string) : n === 20 ? "twenty" : `twenty-${ONES[n - 20]}`;

const hourWord = (hour: number): string => {
  const h = hour % 24;
  if (h === 0) return "midnight";
  if (h === 12) return "noon";
  return number(h % 12);
};

function minutes(n: number): string {
  if (n === 15) return "quarter";
  if (n === 30) return "half";
  return n % 5 === 0 ? number(n) : `${number(n)} ${n === 1 ? "minute" : "minutes"}`;
}

/** "Twenty past nine", "Quarter to noon", "Midnight". */
export function spoken(hour: number, minute: number): string {
  let said: string;
  if (minute === 0) {
    said = hour % 12 === 0 ? hourWord(hour) : `${hourWord(hour)} o'clock`;
  } else if (minute <= 30) said = `${minutes(minute)} past ${hourWord(hour)}`;
  else said = `${minutes(60 - minute)} to ${hourWord(hour + 1)}`;
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** ISO 8601: week 1 holds the year's first Thursday. */
export function weekNumber(date: Date): number {
  const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const thursday = new Date(day);
  thursday.setUTCDate(thursday.getUTCDate() + 3 - ((thursday.getUTCDay() + 6) % 7));
  const first = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  return Math.floor((thursday.getTime() - first) / 604_800_000) + 1;
}

/** How much of the day has passed, 0 to 1. */
export const dayPassed = (date: Date): number =>
  (date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds()) / 86_400;

export const pad = (n: number): string => String(n).padStart(2, "0");

/** The hour as it is written: "9" on a 12 hour clock, "09" on a 24 hour one. */
export const hourText = (hour: number, hour12: boolean): string =>
  hour12 ? String(((hour + 11) % 12) + 1) : pad(hour);

export interface MonthDay {
  date: Date;
  /** Days of the months before and after are only there to fill the weeks. */
  inMonth: boolean;
}

/** The weeks of a month, each of seven days starting on `firstDay` (0 is Sunday). */
export function monthWeeks(year: number, month: number, firstDay: number): MonthDay[][] {
  const lead = (new Date(year, month, 1).getDay() - firstDay + 7) % 7;
  const length = new Date(year, month + 1, 0).getDate();
  return Array.from({ length: Math.ceil((lead + length) / 7) }, (_, week) =>
    Array.from({ length: 7 }, (_, day) => {
      const date = new Date(year, month, week * 7 + day - lead + 1);
      return { date, inMonth: date.getMonth() === ((month % 12) + 12) % 12 };
    }),
  );
}
