/** Shared by the mock backend's parts. Development only. */
import type { Commands } from "../lib/contracts";

export type Handlers = { [K in keyof Commands]?: (args: Commands[K][0]) => Commands[K][1] };

export const HOUR = 3_600_000;
export const now = Date.now();
/** Choices made in the address, such as ?theme=dark. */
export const start = new URLSearchParams(location.search);

let serial = 0;
export const id = (kind: string) => `mock-${kind}-${++serial}`;

export function missing(): never {
  throw { code: "not_found", message: "That item no longer exists." };
}
