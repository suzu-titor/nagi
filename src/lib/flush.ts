const flushers = new Set<() => Promise<unknown>>();

/** Registers work that must finish before Nagi closes. Returns a remover. */
export function onFlush(flush: () => Promise<unknown>): () => void {
  flushers.add(flush);
  return () => flushers.delete(flush);
}

/** Saves everything that is waiting. One failure does not stop the others. */
export async function flushAll(): Promise<void> {
  await Promise.allSettled([...flushers].map((flush) => flush()));
}
