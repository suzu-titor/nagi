/** New versions of Nagi, from its releases on GitHub. */
export interface NewVersion {
  version: string;
  notes: string;
  /** The installer is here, and signed by Nagi. */
  ready: boolean;
}
export interface UpdateStatus {
  current: string;
  /** Null when this is the newest, or nobody has asked yet. */
  found: NewVersion | null;
}
export interface UpdateCommands {
  update_status: [undefined, UpdateStatus];
  /** Asks GitHub. */
  update_check: [undefined, UpdateStatus];
  update_fetch: [undefined, UpdateStatus];
  /** Closes Nagi, installs and opens it again. Call only after everything is saved. */
  update_install: [undefined, null];
}
export interface UpdateEvents {
  /** How much of the installer is here, in percent. */
  "update:progress": number;
}
