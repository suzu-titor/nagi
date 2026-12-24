/**
 * The conversation. One per project is open at a time, and every surface shows
 * the same one. Other areas use only what is exported here.
 */
export {
  hasAttachmentDrag,
  noteToAttachment,
  readDroppedAttachment,
  writeAttachmentDrag,
} from "./attachments";
export { Conversation, type ConversationProps } from "./Conversation";
export { briefFrom, sourceId, toNote } from "./citations";
export { askAbout, comparePages, type PageQuestion, readPage } from "./read";
export {
  onRevealPage,
  type RevealProblem,
  type RevealResult,
  reveal,
  samePage,
  stopReveal,
} from "./reveal";
export {
  activeRun,
  addCapture,
  addContext,
  askNow,
  attachConversationEvents,
  conversation,
  focusComposer,
  focusSend,
  newThread,
  openThread,
  patchDraft,
  prepareBuild,
  refreshList,
  runById,
  runs,
  setNotice,
  setOutcome,
  showWorkspace,
  suitMode,
  threadId,
} from "./state";
export { isActive, replyText } from "./turn";
