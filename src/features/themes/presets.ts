import type { Theme, ThemeColors } from "../../lib/theme";

const theme = (
  id: string,
  name: string,
  base: Theme["base"],
  colors: ThemeColors,
  backdrop: string[] = [],
): Theme => ({ id, name, author: "Nagi", base, colors, backdrop });

/** Nagi's own two, which tokens.css draws by itself. */
export const NAGI_LIGHT = theme("nagi-light", "Nagi Light", "light", {
  chrome: "#e4e4e2",
  sidebar: "#e4e4e2",
  surface: "#fafaf9",
  field: "#eeeeec",
  raised: "#ffffff",
  ink: "#181818",
  accent: "#242424",
  onAccent: "#ffffff",
  float: "#323233",
  floatInk: "#f5f5f5",
  page: "#f6f4ee",
});

export const NAGI_DARK = theme("nagi-dark", "Nagi Dark", "dark", {
  chrome: "#212120",
  sidebar: "#212120",
  surface: "#181818",
  field: "#262626",
  raised: "#292929",
  ink: "#f5f5f5",
  accent: "#e8e8e8",
  onAccent: "#181818",
  float: "#323233",
  floatInk: "#f5f5f5",
  page: "#252322",
});

/**
 * Each of the others comes from a thing. The chrome and the pages keep one temperature,
 * and the accent is the only strong colour.
 */
export const PRESETS: Theme[] = [
  NAGI_LIGHT,
  NAGI_DARK,
  // Ink on black and nothing else. Black is the ground, and what lies on it is only just lifted.
  theme("jet", "Jet", "dark", {
    chrome: "#000000",
    sidebar: "#000000",
    surface: "#0a0a0a",
    field: "#151515",
    raised: "#181818",
    ink: "#ffffff",
    accent: "#ffffff",
    onAccent: "#000000",
    float: "#1c1c1c",
    floatInk: "#ffffff",
    page: "#000000",
  }),
  // Pencil lead under a lamp: lifted off black, for those who find Nagi Dark too deep.
  theme(
    "graphite",
    "Graphite",
    "dark",
    {
      chrome: "#3a3c3b",
      sidebar: "#3a3c3b",
      surface: "#2e302f",
      field: "#383a39",
      raised: "#3d3f3e",
      ink: "#eef0ec",
      accent: "#d5dad1",
      onAccent: "#22251f",
      float: "#474a48",
      floatInk: "#f3f5f1",
      page: "#2e302f",
    },
    ["#454946", "#303231"],
  ),
  // A night sea with the moon on it, so the one accent is ivory and not blue.
  theme(
    "midnight",
    "Midnight",
    "dark",
    {
      chrome: "#0b0f18",
      sidebar: "#0b0f18",
      surface: "#121826",
      field: "#1a2233",
      raised: "#1f2739",
      ink: "#e6e9f1",
      accent: "#e8dfc3",
      onAccent: "#131826",
      float: "#222a3d",
      floatInk: "#eef0f7",
      page: "#111829",
    },
    ["#04060c", "#142140", "#233759"],
  ),
  theme(
    "sakura",
    "Sakura",
    "light",
    {
      chrome: "#ecdee1",
      sidebar: "#ecdee1",
      surface: "#fdf8f8",
      field: "#f4e9eb",
      raised: "#ffffff",
      ink: "#2a1a20",
      accent: "#8d2f52",
      onAccent: "#ffffff",
      float: "#3e2a33",
      floatInk: "#fbf0f3",
      page: "#f7e9e8",
    },
    ["#bca8cc", "#eabcc6", "#f8ded5"],
  ),
  theme(
    "matcha",
    "Matcha",
    "light",
    {
      chrome: "#dde3cc",
      sidebar: "#dde3cc",
      surface: "#fafbf4",
      field: "#eef1e2",
      raised: "#ffffff",
      ink: "#1f2614",
      accent: "#4a6522",
      onAccent: "#fbfdf2",
      float: "#313826",
      floatInk: "#f3f7e8",
      page: "#eef1de",
    },
    ["#bfd093", "#e0e8c4"],
  ),
  theme(
    "lavender",
    "Lavender",
    "light",
    {
      chrome: "#e3dfee",
      sidebar: "#e3dfee",
      surface: "#faf9fd",
      field: "#efecf6",
      raised: "#ffffff",
      ink: "#211c2f",
      accent: "#57438d",
      onAccent: "#ffffff",
      float: "#342d47",
      floatInk: "#f3f0fb",
      page: "#efecf7",
    },
    ["#aa9cd4", "#d8cfee", "#f2e8ee"],
  ),
  theme(
    "ocean",
    "Ocean",
    "dark",
    {
      chrome: "#102a2e",
      sidebar: "#102a2e",
      surface: "#0c2125",
      field: "#163439",
      raised: "#1a3b41",
      ink: "#e4f1ef",
      accent: "#86d4c4",
      onAccent: "#062420",
      float: "#1f4046",
      floatInk: "#ecf8f6",
      page: "#0e262b",
    },
    ["#072126", "#0f484e", "#1c6660"],
  ),
  theme(
    "espresso",
    "Espresso",
    "dark",
    {
      chrome: "#2b221d",
      sidebar: "#2b221d",
      surface: "#201915",
      field: "#302620",
      raised: "#382d26",
      ink: "#f2e9df",
      accent: "#d9a86d",
      onAccent: "#29190a",
      float: "#45372e",
      floatInk: "#f9f1e7",
      page: "#251d18",
    },
    ["#19110d", "#3b271c", "#6c4931"],
  ),
  // Laid paper and iron gall ink: the quietest of all, and no gradient.
  theme("paper", "Paper", "light", {
    chrome: "#e6e1d5",
    sidebar: "#e6e1d5",
    surface: "#fbf8f0",
    field: "#f0ece0",
    raised: "#fffdf7",
    ink: "#232018",
    accent: "#4b3a27",
    onAccent: "#fbf7ec",
    float: "#3a342a",
    floatInk: "#f7f2e5",
    page: "#f3eee1",
  }),
];

/**
 * Two for the holidays: good card, pine, berries and candlelight. They are always here, so
 * whoever wears one keeps it, and are offered only in season (features/sky/season.ts).
 */
export const HOLIDAY: Theme[] = [
  // Card stock with a grey-green winter sky behind it, printed in berry.
  theme(
    "christmas-morning",
    "Christmas Morning",
    "light",
    {
      chrome: "#dce2d9",
      sidebar: "#dce2d9",
      surface: "#fbfbf6",
      field: "#eef0e8",
      raised: "#ffffff",
      ink: "#1a2620",
      accent: "#8c2338",
      onAccent: "#fffaf3",
      float: "#1f3a2f",
      floatInk: "#f8f1e0",
      page: "#f4f4ec",
    },
    ["#8fb3cd", "#cbdce5", "#f7e4d6"],
  ),
  // The same card after dark, with the candles lit and berries for what comes and goes.
  theme(
    "christmas-eve",
    "Christmas Eve",
    "dark",
    {
      chrome: "#14251d",
      sidebar: "#14251d",
      surface: "#101d17",
      field: "#1b2e25",
      raised: "#21362c",
      ink: "#f2ede0",
      accent: "#e6bd72",
      onAccent: "#241803",
      float: "#54202e",
      floatInk: "#fbefe0",
      page: "#152720",
    },
    ["#070f14", "#0f2522", "#1d3a30"],
  ),
];

const OWN = [...PRESETS, ...HOLIDAY];
export const BUILT_IN = new Set(OWN.map((t) => t.id));

/** The person's themes after Nagi's. */
export const allThemes = (custom: Theme[]): Theme[] => [
  ...OWN,
  ...custom.filter((t) => !BUILT_IN.has(t.id)),
];

/** The chosen theme for light or for dark, or Nagi's own if it is gone or changed sides. */
export function themeFor(base: Theme["base"], id: string, custom: Theme[]): Theme {
  const found = allThemes(custom).find((t) => t.id === id && t.base === base);
  return found ?? (base === "light" ? NAGI_LIGHT : NAGI_DARK);
}
