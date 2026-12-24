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
export { sourceId, toNote } from "./citations";
export { type RevealResult, reveal } from "./reveal";
export {
  addCapture,
  addContext,
  askNow,
  attachConversationEvents,
  conversation,
  focusComposer,
  newThread,
  openThread,
  prepareBuild,
  refreshList,
  runById,
  runs,
  setOutcome,
  showWorkspace,
  threadId,
} from "./state";
export { isActive, replyText } from "./turn";
