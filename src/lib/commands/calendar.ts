/** Calendars for the new tab page. Nagi only reads them. Command name -> [arguments, result]. */

export interface CalendarInfo {
  id: string;
  name: string;
  /** Its owner can add an event on Google's own page. */
  google: boolean;
  shown: boolean;
  fetchedAt: number;
  /** Why this is an old answer, when asking again did not work. */
  problem: string | null;
}

export interface CalendarEvent {
  /** The id of its calendar. */
  calendar: string;
  title: string;
  place: string;
  allDay: boolean;
  /** For a whole day "2026-12-27", otherwise a moment in milliseconds. */
  start: string | number;
  /** The first day or moment after it. */
  end: string | number;
}

export interface CalendarCommands {
  calendar_list: [undefined, CalendarInfo[]];
  /** Days as "2026-12-27", `to` not included. */
  calendar_events: [{ from: string; to: string }, CalendarEvent[]];
  /** Asks every calendar again. */
  calendar_refresh: [undefined, CalendarInfo[]];
  calendar_add: [{ address: string }, CalendarInfo];
  /** What was connected just now from the settings of Google Calendar in this tab. */
  calendar_look: [{ tabId: string }, CalendarInfo[]];
  calendar_show: [{ id: string; shown: boolean }, null];
  calendar_remove: [{ id: string }, null];
}
