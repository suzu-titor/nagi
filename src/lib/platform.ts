/** Which desktop this copy is running on. The interface webview's user agent is enough. */
export type Platform = "windows" | "macos" | "linux";

export function platform(): Platform {
  const ua = navigator.userAgent;
  if (/Mac|iPhone|iPad/.test(ua)) return "macos";
  if (/Linux/.test(ua) && !/Android/.test(ua)) return "linux";
  return "windows";
}

export const isMac = () => platform() === "macos";
export const isWindows = () => platform() === "windows";
