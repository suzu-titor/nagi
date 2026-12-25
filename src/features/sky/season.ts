/** When the Christmas themes are offered, and who wears them. */
import type { Theme } from "../../lib/theme";
import { HOLIDAY } from "../themes/presets";

/** Offered from 1 December to 6 January, by the computer's own calendar. */
export function inSeason(time: number): boolean {
  const now = new Date(time);
  return now.getMonth() === 11 || (now.getMonth() === 0 && now.getDate() <= 6);
}

/** The three days on which the start screen may mention it. */
export function isChristmas(time: number): boolean {
  const now = new Date(time);
  return now.getMonth() === 11 && now.getDate() >= 24 && now.getDate() <= 26;
}

/** "2026-12-25", by the computer's own calendar. */
export function dayOf(time: number): string {
  const now = new Date(time);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/**
 * Snow on the start screen belongs to Nagi's own two, known by their ids. A theme file is
 * only colours and cannot ask for it.
 */
export const isFestive = (theme: Theme): boolean => HOLIDAY.some((t) => t.id === theme.id);
