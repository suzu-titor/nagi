/** Pointing at a part of a page. Command name -> [arguments, result], as in `../contracts.ts`. */
export type PickMode = "element" | "region";
export type PickStep = "here" | "parent" | "child" | "next" | "previous";

export interface Spot {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Every word in it is the page's. */
export interface Picked {
  tabId: string;
  url: string;
  /** As a person would call it, such as "button.save". */
  name: string;
  selector: string;
  html: string;
  styles: string;
  text: string;
  /** Where it is in the pane. */
  spot: Spot;
  /** A `data:` address. */
  picture: string | null;
  region: boolean;
}

export interface PickCommands {
  /** Turns it on, or goes on after something was chosen. */
  pick_start: [{ id: string; mode: PickMode }, null];
  pick_end: [{ id: string }, null];
  /** Chooses by key, from what is chosen now. */
  pick_step: [{ id: string; to: PickStep }, null];
}

export interface PickEvents {
  "pick:picked": Picked;
  /** The part is elsewhere in the pane now. */
  "pick:moved": { tabId: string; spot: Spot };
  /** Escape, with the keyboard in the page. */
  "pick:ended": { tabId: string };
  /** What was chosen could not be read. */
  "pick:missed": { tabId: string };
}
