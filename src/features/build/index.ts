import { lazy } from "solid-js";
import "./build.css";

export { AgentPane } from "./AgentPane";
export { FilesPane } from "./FilesPane";
export { PreviewPane } from "./PreviewPane";
export { stopPreview } from "./preview-state";
export { ReviewPane } from "./ReviewPane";

// The editor and terminal are most of Nagi's code, so they load when first shown.
export const EditorPane = lazy(async () => ({
  default: (await import("./EditorPane")).EditorPane,
}));
export const TerminalPane = lazy(async () => ({
  default: (await import("./TerminalPane")).TerminalPane,
}));
