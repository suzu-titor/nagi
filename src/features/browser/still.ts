/**
 * Resolves once a picture is on the screen, and not merely drawn: frames can pass before what was
 * drawn in them is seen. The browser says when, and it is never waited for long.
 */
export function onScreen(picture: Element): Promise<void> {
  return new Promise((resolve) => {
    let watcher: PerformanceObserver | undefined;
    const done = () => {
      clearTimeout(timer);
      watcher?.disconnect();
      resolve();
    };
    const timer = setTimeout(done, 160);
    try {
      watcher = new PerformanceObserver((list) => {
        const seen = list.getEntries() as (PerformanceEntry & { element?: Element | null })[];
        if (seen.some((entry) => entry.element === picture)) done();
      });
      watcher.observe({ type: "element", buffered: true });
    } catch {
      // Without that word, the time above has to do.
    }
  });
}
