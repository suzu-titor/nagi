import type { BuildTool } from "../../lib/contracts";
import type { IconName } from "../../ui";

/** What can open beside the conversation in Build, in the order it is offered. */
export const TOOLS: { value: BuildTool; label: string; icon: IconName }[] = [
  { value: "browser", label: "Browser", icon: "browse" },
  { value: "files", label: "Files", icon: "folder" },
  { value: "editor", label: "Editor", icon: "file" },
  { value: "changes", label: "Changes", icon: "review" },
  { value: "terminal", label: "Terminal", icon: "terminal" },
  { value: "preview", label: "Preview", icon: "preview" },
];

export const toolLabel = (tool: BuildTool) => TOOLS.find((t) => t.value === tool)?.label ?? tool;
