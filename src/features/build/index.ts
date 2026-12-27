import { lazy } from "solid-js";
import "./build.css";

export { letGoOfFiles, refreshOpenFiles } from "./editor-state";
export { FilesPane } from "./FilesPane";
export { createGitSummary } from "./git-summary";
export { PreviewPane } from "./PreviewPane";
export { endPreview, leaveProposal, previewFrom, previewRun } from "./preview-state";
export { ReviewPane } from "./ReviewPane";
export { projectChanged } from "./review-state";

// The editor and terminal are most of Nagi's code, so they load when first shown.
export const EditorPane = lazy(async () => ({
  default: (await import("./EditorPane")).EditorPane,
}));
export const TerminalPane = lazy(async () => ({
  default: (await import("./TerminalPane")).TerminalPane,
}));
