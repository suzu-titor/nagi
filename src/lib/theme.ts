/**
 * A theme is data: named colours and a few numbers, never styles or scripts. A shared
 * theme file is checked by `parseTheme` and can only ever set what is listed here.
 */
export interface ThemeColors {
  /** The window around the pages: toolbar, sidebar and title bar. */
  chrome: string;
  sidebar: string;
  /** Panels, conversations and notes. */
  surface: string;
  /** Fields and code lying on a surface. */
  field: string;
  raised: string;
  ink: string;
  accent: string;
  /** Text on the accent. */
  onAccent: string;
  /** Menus and other parts that come and go. */
  float: string;
  floatInk: string;
  /** Behind the new tab page and the greeting. */
  page: string;
}

export interface Theme {
  /** Lowercase letters, digits and dashes. Built-in ones cannot be replaced. */
  id: string;
  name: string;
  author: string;
  base: "light" | "dark";
  colors: ThemeColors;
  /** Two or three colours for the new tab page, top to bottom, or none. */
  backdrop: string[];
}

/** The outside of a theme file. */
export interface ThemeFile {
  nagiTheme: 1;
  theme: Theme;
}
