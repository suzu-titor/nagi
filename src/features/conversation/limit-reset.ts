/** Pure parser for usage-limit error messages with local reset timestamps. */

export interface LimitResetInfo {
  isLimit: boolean;
  resetAt: number | null;
  label: string | null;
}

const TIME_RE = /try again at\s+(?:(\d{4})-(\d{2})-(\d{2})\s+)?(\d{1,2}):(\d{2})/i;
const LIMIT_RE = /usage limit|rate limit|limit reached|quota exceeded/i;

/** Extracts whether a run error is a usage limit and, if stated, its local reset time (epoch ms). */
export function parseLimitReset(
  message: string | null | undefined,
  now = Date.now(),
): LimitResetInfo {
  if (!message || !LIMIT_RE.test(message)) {
    return { isLimit: false, resetAt: null, label: null };
  }
  const m = TIME_RE.exec(message);
  if (!m) return { isLimit: true, resetAt: null, label: null };

  const hours = Number(m[4]);
  const minutes = Number(m[5]);
  if (hours > 23 || minutes > 59) return { isLimit: true, resetAt: null, label: null };

  const target = new Date(now);
  if (m[1] && m[2] && m[3]) {
    target.setFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    target.setHours(hours, minutes, 5, 0);
  } else {
    target.setHours(hours, minutes, 5, 0);
    // If the clock time already passed today, it refers to tomorrow.
    if (target.getTime() <= now) target.setDate(target.getDate() + 1);
  }
  const resetAt = target.getTime();
  const label = target.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return { isLimit: true, resetAt, label };
}
