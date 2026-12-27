/** Conversations that belong to another one. Command name -> [arguments, result]. */
import type { Thread } from "../contracts";

export interface BesideCommands {
  /** The side chats of a conversation, the newest first. */
  side_list: [{ threadId: string }, Thread[]];
  /** A side chat without a message yet: a new one, or one that was never used. */
  side_create: [{ threadId: string }, Thread];
}
