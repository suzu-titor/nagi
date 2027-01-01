/**
 * The conversation. Browse, Research and Build each have one open of their own, and going
 * from one to another brings that one back. Other areas use only what is exported here, except that App
 * loads the component itself, so the first screen does not wait for it.
 */

export { AiContextSettings } from "./AiContextSettings";
export {
  hasAttachmentDrag,
  notebookToAttachment,
  noteToAttachment,
  readDroppedAttachment,
  readDroppedNotebook,
  readDroppedSource,
  writeAttachmentDrag,
  writeNotebookDrag,
  writeSourceDrag,
} from "./attachments";
export type { ConversationProps } from "./Conversation";
export { briefFrom, sourceId, toNote } from "./citations";
export { composerKey } from "./composer-keys";
export { nameOf, talkItem } from "./mentions";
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
  type ChoicePatch,
  chosenEffort,
  chosenModel,
  chosenProvider,
  conversation,
  draftElsewhere,
  emptyDraft,
  filed,
  focusComposer,
  focusSend,
  letGo,
  loadProviders,
  modelName,
  newThread,
  nextSourceLabel,
  openThread,
  patchDraft,
  pickedEffort,
  pickedModel,
  prepareBuild,
  providers,
  refreshList,
  runById,
  runs,
  send,
  setNotice,
  setOutcome,
  showWorkspace,
  startTask,
  takePrepared,
  threadId,
  unready,
  whyNot,
  withChoice,
} from "./state";
export { isActive, nextTurn, replyText } from "./turn";
export { addFiles } from "./uploads";
