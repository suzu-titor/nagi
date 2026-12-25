/**
 * Theme files. Command name -> [arguments, result], as in `../contracts.ts`, which
 * includes these. The file dialog opens in the core, so no path crosses this line.
 */
export interface ThemeCommands {
  /** The text of the file the person picks, or null if they cancel. */
  theme_import: [undefined, string | null];
  /** Saves where the person says. False if they cancel. */
  theme_export: [{ name: string; text: string }, boolean];
}
