import type { User } from "./state";

/** What someone can pick for themselves, drawn like Nagi's icons. The core knows these names. */
export const SYMBOLS = {
  sun: "M10.7 8a2.7 2.7 0 1 1-5.4 0 2.7 2.7 0 0 1 5.4 0ZM8 1.9v1.2M8 12.9v1.2M1.9 8h1.2M12.9 8h1.2M3.7 3.7l.8.8M11.5 11.5l.8.8M3.7 12.3l.8-.8M11.5 4.5l.8-.8",
  moon: "M13 9.6A5.4 5.4 0 0 1 6.4 3a5.4 5.4 0 1 0 6.6 6.6Z",
  star: "m8 2.3 1.75 3.6 3.95.55-2.87 2.77.7 3.93L8 11.28l-3.53 1.87.7-3.93L2.3 6.45l3.95-.55z",
  wave: "M2.4 5.6c1.4-1.2 2.4-1.2 3.7 0s2.4 1.2 3.8 0 2.4-1.2 3.7 0M2.4 10.4c1.4-1.2 2.4-1.2 3.7 0s2.4 1.2 3.8 0 2.4-1.2 3.7 0",
  leaf: "M3.4 12.6C2.6 6.7 6.2 3.3 13 3c.2 6.6-3 10.4-8.3 9.2M3 13.6c1.3-3.1 3.2-5.2 6-6.6",
  boat: "M8 2.2v8M8 2.8c2.4 1.7 3.7 3.5 4.2 5.7H8M6.3 5.2C5.4 6.2 4.7 7.3 4.4 8.5M2.4 10.7h11.2c-.6 1.7-1.6 2.7-3 2.7H5.4c-1.4 0-2.4-1-3-2.7Z",
} as const;
export type SymbolName = keyof typeof SYMBOLS;

export const symbolLabel = (name: string) => `${name[0]?.toUpperCase()}${name.slice(1)}`;

/** A user's symbol on a small round ground. The name is always written beside it. */
export function Badge(props: { user: Pick<User, "symbol">; size?: "large" }) {
  return (
    <span class="user-badge" data-size={props.size}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d={SYMBOLS[props.user.symbol as SymbolName] ?? SYMBOLS.sun} />
      </svg>
    </span>
  );
}
