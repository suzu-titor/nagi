/** Helpers that turn saved data of any age into complete, valid preferences. */

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * `base` with every saved value that has the same type. Lists are taken as they
 * are, so their owner checks them. A null in `base` accepts nothing: name such a
 * field yourself.
 */
export function fill<T>(base: T, saved: unknown): T {
  if (isRecord(base)) {
    if (!isRecord(saved)) return base;
    return Object.fromEntries(
      Object.entries(base).map(([key, value]) => [
        key,
        Object.hasOwn(saved, key) ? fill(value, saved[key]) : value,
      ]),
    ) as T;
  }
  if (Array.isArray(base)) return (Array.isArray(saved) ? saved : base) as T;
  if (typeof saved !== typeof base || base === null) return base;
  return typeof saved === "number" && !Number.isFinite(saved) ? base : (saved as T);
}

export const oneOf = <T extends string>(allowed: readonly T[], saved: unknown, base: T): T =>
  allowed.includes(saved as T) ? (saved as T) : base;

export const within = (low: number, high: number, value: number): number =>
  Math.min(high, Math.max(low, value));

export const textOrNull = (saved: unknown): string | null =>
  typeof saved === "string" && saved.trim() ? saved : null;

/** One saved field of something that may not be an object at all. */
export const field = (saved: unknown, key: string): unknown =>
  isRecord(saved) ? saved[key] : undefined;
