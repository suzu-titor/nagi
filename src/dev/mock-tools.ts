/** Shared by the mock backend's parts. Development only. */
import type { Commands } from "../lib/contracts";

export type Handlers = { [K in keyof Commands]?: (args: Commands[K][0]) => Commands[K][1] };

/** Choices made in the address, such as ?theme=dark. */
export const start = new URLSearchParams(location.search);

/** ?now=2026-12-25T22:30 sets the clock, which then runs on from there. */
const wanted = Date.parse(start.get("now") ?? "");
if (Number.isFinite(wanted)) {
  const Real = Date;
  const ahead = wanted - Real.now();
  globalThis.Date = class extends Real {
    constructor(...args: [] | [number | string]) {
      if (args.length) super(...(args as [number]));
      else super(Real.now() + ahead);
    }
    static override now = () => Real.now() + ahead;
  } as DateConstructor;
}

export const HOUR = 3_600_000;
export const now = Date.now();

let serial = 0;
export const id = (kind: string) => `mock-${kind}-${++serial}`;

export function missing(): never {
  throw { code: "not_found", message: "That item no longer exists." };
}
