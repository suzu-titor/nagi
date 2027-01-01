/**
 * Build: the open source T3 Code, which Nagi's core runs as a local service and shows in a view
 * of its own. Command name -> [arguments, result], as in `../contracts.ts`.
 */
import type { Bounds } from "../contracts";

/** "off" until Build or an agent needs it. After "failed", asking again tries again. */
export interface T3Status {
  state: "off" | "starting" | "ready" | "failed";
  /** What happened and what to do, for "failed". */
  message: string | null;
}

export type T3ThreadState =
  | "idle"
  | "working"
  /** It asks whether it may do something. */
  | "permission"
  /** It asks something it needs to know. */
  | "question"
  | "failed"
  | "done";

/** A question an agent asks in words, with what can be chosen. */
export interface T3Question {
  id: string;
  question: string;
  options: { value: string; label: string; description: string }[];
  several: boolean;
  /** Words of the person's own are an answer too. */
  own: boolean;
}

/** Something that waits for the person in a conversation of Build. */
export interface T3Ask {
  requestId: string;
  askedAt: number;
  name: string;
  detail: string;
  /** Null for a yes or no. */
  questions: T3Question[] | null;
  /** Only Build's own page can show it as it is meant. */
  there: boolean;
}

export interface T3Thread {
  id: string;
  /** The project of Nagi. Null when it has none, or one that Nagi no longer has. */
  workspaceId: string | null;
  title: string;
  state: T3ThreadState;
  /**
   * The page its last turn wrote, or the project's `index.html`, for `openPageOf`. Null when there
   * is none, and while it only works through a server of the project's own.
   */
  page: string | null;
  asks: T3Ask[];
  /** Something came that the person has not looked at. */
  unread: boolean;
  settled: boolean;
  createdAt: number;
  updatedAt: number;
}

/** A file that goes with the first message. Give its words, or its bytes as base64. */
export type T3Attachment = { name: string; mime: string } & ({ text: string } | { data: string });

export interface T3Model {
  /**
   * "claudeAgent", "codex", "gemini", "grok" and so on. When it is not there or not signed
   * in, nothing starts, with the code "assistant_not_ready".
   */
  provider: string;
  /** Null takes the agent's usual one. */
  model: string | null;
}

export interface T3Start {
  workspaceId: string;
  /** Null has one written from the message. */
  title: string | null;
  message: string;
  attachments: T3Attachment[];
  /** Null takes what the person uses for new conversations. */
  model: T3Model | null;
  /**
   * What it may do without asking. Null takes what the person set for new conversations. Use
   * "ask" for a message that carries words from the web.
   */
  permissions: "ask" | "edits" | "full" | null;
  /**
   * The project's own folder, a worktree on a branch of its own, or that where the project can
   * have one. Null takes the person's.
   */
  place: "project" | "worktree" | "apart" | null;
  /** Names this request. Asked again under the same name, it is started only once. */
  request: string;
}

/** What a new conversation has in its message box, unsent. */
export interface T3Draft {
  message: string;
  attachments: T3Attachment[];
}

/** Nagi's look for the page to wear: its tokens without the dashes, as computed values. */
export interface T3Look {
  dark: boolean;
  tokens: Record<string, string>;
  /** The other modes its switch offers, and whether something there waits. */
  modes: { name: "browse" | "research"; waits: boolean }[];
  /** Projects of Nagi's other modes and archived ones, by workspace. They are listed last. */
  aside: string[];
  /** Who answers a new conversation until the person chooses there. Null leaves it to Build. */
  usual: string | null;
  /** What waits for the person in a new conversation, from the settings. */
  waits: "all" | "edits" | "auto" | null;
  /** The model that goes with the usual assistant, if one was chosen. */
  model: string | null;
  /** How large the text is, where 1 is the usual size, and whether nothing is to move. */
  scale: number;
  still: boolean;
  /** Where the sidebar is, and whether it hides itself until the pointer is at its edge. */
  side: "left" | "right";
  hides: boolean;
  /** The sides, "left", "right" or both, where something of Nagi's stands with its own margin. */
  flush: string;
}

export interface T3Commands {
  /** False when this Nagi has only its earlier Build, or was told to keep to it. */
  t3_here: [undefined, boolean];
  t3_look: [{ look: T3Look }, null];
  t3_status: [undefined, T3Status];
  /** Starts it if need be and comes back once it answers. */
  t3_ensure: [undefined, T3Status];
  /** Has the project there, trusted and under its name. The id is the same in both. */
  t3_project: [{ workspaceId: string }, string];
  /** Sends the message in a new conversation. Returns its id. */
  t3_start: [T3Start, string];
  /** Stops what runs in a conversation. One that has ended already is left as it is. */
  t3_stop: [{ threadId: string }, null];
  /** Sends a message in a conversation that is there. */
  t3_add: [{ threadId: string; message: string; attachments: T3Attachment[] }, null];
  /** The person's answer: a yes or no, with words along a no, or what was chosen by question. */
  t3_answer: [
    {
      threadId: string;
      requestId: string;
      allow: boolean | null;
      said: string | null;
      answers: Record<string, string | string[]> | null;
    },
    null,
  ];
  t3_threads: [undefined, T3Thread[]];
  /**
   * Where the view goes: a conversation, a new one in a project, or where it was. With `here`
   * the draft goes into the message box that is on screen.
   */
  t3_go: [{ threadId?: string; workspaceId?: string; draft?: T3Draft; here?: boolean }, null];
  /** The address of a page that a conversation made. The core finds its folder itself. */
  t3_page: [{ threadId: string; path: string }, { workspaceId: string; url: string }];
  /** Where an assistant, by Nagi's name for it, is set up and signed in to. */
  t3_assistant: [{ provider: string }, null];
  /** A page of Build's own settings, by its name there. */
  t3_settings: [{ page: string }, null];
  /** Whether the view has drawn, for a window that comes to it later. */
  t3_ready: [undefined, boolean];
  t3_show: [{ bounds: Bounds; under: boolean }, boolean];
  t3_bounds: [{ bounds: Bounds }, null];
  t3_hide: [undefined, null];
  /** Opens or closes its sidebar. */
  t3_sidebar: [undefined, null];
  /**
   * The pointer is at the window's edge beside the page, or no longer. With `now` its list is there
   * or gone at once, without a movement.
   */
  t3_peek: [{ out: boolean; now?: boolean }, null];
  t3_snapshot: [undefined, string | null];
  /** A smaller one, to keep for when the person comes back. */
  t3_keepsake: [undefined, string | null];
  t3_reload: [undefined, null];
  t3_focus: [undefined, null];
}

export interface T3Events {
  "t3:status": T3Status;
  "t3:threads": T3Thread[];
  /** The view has drawn, or has gone, or takes longer than it ever should. */
  "t3:view": { ready: boolean; late?: boolean };
  /** Projects came or were renamed there. */
  "t3:projects": null;
  /** Its switch was used. */
  "t3:mode": { mode: "browse" | "research" };
  /** A mode was taken off its switch, and the pointer still holds it. */
  "t3:lift": { mode: "browse" | "research" | "build" };
  /** A link out of Build, for a tab. */
  "t3:link": { url: string };
  /** A page that a conversation made, for a tab. */
  "t3:page": { threadId: string; path: string };
  /** A key of Nagi's that was pressed in the page. */
  "t3:shortcut": { combo: string };
}
