const flushers = new Set<() => Promise<unknown>>();

/** Registers work that must finish before Nagi closes. Returns a remover. */
export function onFlush(flush: () => Promise<unknown>): () => void {
  flushers.add(flush);
  return () => flushers.delete(flush);
}

/** Saves everything that is waiting. One failure does not stop the others. */
export async function flushAll(strict = false): Promise<void> {
  const results = await Promise.allSettled([...flushers].map((flush) => flush()));
  if (strict && results.some((r) => r.status === "rejected"))
    throw new Error("Could not save changes.");
}
