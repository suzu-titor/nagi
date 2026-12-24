/**
 * The conversation. One per project is open at a time, and every surface shows
 * the same one. Other areas use only what is exported here, except that App
 * loads the component itself, so the first screen does not wait for it.
 */
export {
  hasAttachmentDrag,
  noteToAttachment,
  readDroppedAttachment,
  writeAttachmentDrag,
} from "./attachments";
export type { ConversationProps } from "./Conversation";
export { sourceId, toNote } from "./citations";
export { readPage, readSelection } from "./read";
export { onRevealPage, type RevealResult, reveal, stopReveal } from "./reveal";
export {
  activeRun,
  addCapture,
  addContext,
  askNow,
  attachConversationEvents,
  conversation,
  focusComposer,
  newThread,
  openThread,
  patchDraft,
  prepareBuild,
  refreshList,
  runById,
  runs,
  setOutcome,
  showWorkspace,
  suitMode,
  threadId,
} from "./state";
export { isActive, replyText } from "./turn";
