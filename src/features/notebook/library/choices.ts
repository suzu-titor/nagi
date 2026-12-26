import type { CoverColor, CoverSymbol, CoverTexture, Notebook } from "../../../lib/contracts";
import { SYMBOLS } from "./symbols";

/** In the order they are offered. The first notebook is the calm sea. */
export const COLOURS: { value: CoverColor; name: string }[] = [
  { value: "blue", name: "Blue" },
  { value: "teal", name: "Teal" },
  { value: "green", name: "Green" },
  { value: "amber", name: "Amber" },
  { value: "sand", name: "Sand" },
  { value: "rose", name: "Rose" },
  { value: "violet", name: "Violet" },
  { value: "slate", name: "Slate" },
];

export const SYMBOL_NAMES: Record<CoverSymbol, string> = {
  wave: "Wave",
  leaf: "Leaf",
  lamp: "Lamp",
  compass: "Compass",
  flask: "Flask",
  book: "Open book",
  gear: "Gear",
  star: "Star",
  house: "House",
  pencil: "Pencil",
  code: "Code",
  globe: "Globe",
  coin: "Coins",
  heart: "Heart",
  note: "Music",
  camera: "Camera",
  plane: "Paper plane",
  cup: "Cup",
  people: "People",
  paw: "Paw",
};

export const TEXTURES: { value: CoverTexture; label: string }[] = [
  { value: "cloth", label: "Cloth" },
  { value: "paper", label: "Paper" },
];

/** The one used by the fewest notebooks, so that new books do not look like the old ones. */
function rarest<T>(offered: T[], used: T[]): T {
  const times = (value: T) => used.filter((u) => u === value).length;
  return offered.reduce((best, value) => (times(value) < times(best) ? value : best));
}

export function freshCover(books: readonly Notebook[]) {
  return {
    color: rarest(
      COLOURS.map((c) => c.value),
      books.map((b) => b.color),
    ),
    symbol: rarest(
      Object.keys(SYMBOLS) as CoverSymbol[],
      books.map((b) => b.symbol),
    ),
    texture: "cloth" as const,
    picture: null,
  };
}
