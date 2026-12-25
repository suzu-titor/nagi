/**
 * The conversation. One per project is open at a time, and every surface shows
 * the same one. Other areas use only what is exported here, except that App
 * loads the component itself, so the first screen does not wait for it.
 */

export { AiContextSettings } from "./AiContextSettings";
export {
  hasAttachmentDrag,
  noteToAttachment,
  readDroppedAttachment,
  writeAttachmentDrag,
} from "./attachments";
export type { ConversationProps } from "./Conversation";
export { briefFrom, sourceId, toNote } from "./citations";
export { ProviderMark } from "./ProviderMark";
export { onPages } from "./page";
export {
  askAbout,
  comparePages,
  fitCaptures,
  type PageQuestion,
  prepareCaptures,
  readPage,
} from "./read";
export {
  onRevealKept,
  onRevealPage,
  type RevealProblem,
  type RevealResult,
  reveal,
  revealLive,
  samePage,
  stopReveal,
} from "./reveal";
export { conversationInSight, keepUnread } from "./seen";
export {
  activeRun,
  addCapture,
  addContext,
  askNow,
  attachConversationEvents,
  conversation,
  focusComposer,
  focusSend,
  modelName,
  newThread,
  nextSourceLabel,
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
