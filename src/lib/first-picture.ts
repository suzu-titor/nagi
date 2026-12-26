/** Longest wait for a picture that is not reported, in milliseconds. */
const LIMIT = 1_500;

/**
 * Calls back once something of the page is really on the screen. The first frame with a sky in
 * it takes a while to reach it, long after the page has been laid out.
 */
export function onFirstPicture(then: () => void): void {
  let told = false;
  const tell = () => {
    if (told) return;
    told = true;
    clearTimeout(limit);
    then();
  };
  const limit = setTimeout(tell, LIMIT);
  if (!globalThis.PerformanceObserver?.supportedEntryTypes?.includes("paint")) {
    requestAnimationFrame(tell);
    return;
  }
  const watch = new PerformanceObserver((seen) => {
    if (!seen.getEntriesByName("first-contentful-paint").length) return;
    watch.disconnect();
    tell();
  });
  watch.observe({ type: "paint", buffered: true });
}
