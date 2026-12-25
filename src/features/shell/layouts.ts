import type { Origin } from "../../lib/contracts";

export const LAYOUTS = [
  { value: "browse", label: "Browse", icon: "browse" },
  { value: "research", label: "Research", icon: "research" },
  { value: "build", label: "Build", icon: "build" },
] as const;

/** The name and sign of the place a conversation belongs to. */
export const layoutOf = (origin: Origin) => LAYOUTS.find((l) => l.value === origin) ?? LAYOUTS[0];
