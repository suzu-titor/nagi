/** What Settings needs from the core besides the services in `./system`. */
export interface SettingsCommands {
  user_change: [
    { action: import("../../features/users/state").Action },
    import("../../features/users/state").Users,
  ];
  /**
   * The keys a page hands to Nagi. Every other key stays with the page. `tools` are those of
   * them that find and zoom, which an app and a PDF answer themselves.
   */
  keys_forward: [{ combos: string[]; tools: string[] }, null];
  /** Closes Nagi and starts it again. Call only after everything is saved. */
  app_restart: [undefined, null];
}
