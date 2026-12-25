/** What Settings needs from the core besides the services in `./system`. */
export interface SettingsCommands {
  /** The keys a page hands to Nagi. Every other key stays with the page. */
  keys_forward: [{ combos: string[] }, null];
  /** Closes Nagi and starts it again. Call only after everything is saved. */
  app_restart: [undefined, null];
}
