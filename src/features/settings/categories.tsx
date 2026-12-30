/**
 * What Settings holds, in order. A feature adds its settings by naming its section
 * component in the list of its category. A category with no section is not shown.
 *
 * Import a section from its own file: its folder's index can lead back here.
 */
import type { Component } from "solid-js";
import { AppsSettings } from "../apps/AppsSettings";
import { AgentSettings } from "../conversation/AgentSettings";
import { AiContextSettings } from "../conversation/AiContextSettings";
import { DictationSettings } from "../dictation/DictationSettings";
import { NewTabSettings } from "../newtab/NewTabSettings";
import { WritingSettings } from "../notebook/WritingSettings";
import { LayoutSettings } from "../shell/LayoutSettings";
import { TaskSettings } from "../tasks/TaskSettings";
import { LookSettings, ThemeSettings } from "../themes";
import { PageSettings } from "../themes/PageSettings";
import { ToolSettings } from "../tools/ToolSettings";
import { UsageSettings } from "../usage/UsageSettings";
import { UserSettings } from "../users/UserSettings";
import { Bookmarks } from "./Bookmarks";
import { Downloads } from "./downloads/DownloadList";
import { GeneralSettings } from "./General";
import { History } from "./History";
import { KeyboardSettings } from "./Keyboard";
import { PerformanceSettings } from "./Performance";
import { Permissions } from "./Permissions";
import { PrivacySettings } from "./Privacy";
import { SearchSettings } from "./SearchSettings";
import { ShortcutSettings } from "./Shortcuts";
import { StartScreen } from "./StartScreen";
import type { CategoryId, ViewId } from "./state";

export interface Category {
  id: CategoryId;
  label: string;
  sections: Component[];
}

const ALL: Category[] = [
  { id: "general", label: "General", sections: [GeneralSettings] },
  { id: "users", label: "Users", sections: [UserSettings] },
  { id: "search", label: "Search", sections: [SearchSettings] },
  {
    id: "appearance",
    label: "Appearance",
    sections: [ThemeSettings, LookSettings, PageSettings, StartScreen],
  },
  { id: "layout", label: "Layout", sections: [LayoutSettings] },
  { id: "newtab", label: "New tab", sections: [NewTabSettings, ShortcutSettings] },
  { id: "apps", label: "Applications", sections: [AppsSettings] },
  { id: "privacy", label: "Privacy and security", sections: [PrivacySettings] },
  { id: "performance", label: "Performance", sections: [PerformanceSettings] },
  {
    id: "ai",
    label: "AI and agents",
    sections: [AgentSettings, AiContextSettings, DictationSettings],
  },
  { id: "tools", label: "Tools for builds", sections: [ToolSettings] },
  { id: "tasks", label: "Scheduled tasks", sections: [TaskSettings] },
  { id: "usage", label: "Usage", sections: [UsageSettings] },
  { id: "research", label: "Research and notebooks", sections: [WritingSettings] },
  { id: "keyboard", label: "Keyboard", sections: [KeyboardSettings] },
];

export const CATEGORIES = ALL.filter((category) => category.sections.length > 0);

/** Pages of their own inside a category, reached from a row there. */
export const VIEWS: Record<
  ViewId,
  { category: CategoryId; title: string; page: Component<{ openUrl: (url: string) => void }> }
> = {
  bookmarks: { category: "general", title: "Bookmarks", page: Bookmarks },
  history: { category: "privacy", title: "History", page: History },
  permissions: { category: "privacy", title: "Site permissions", page: Permissions },
  downloads: { category: "general", title: "Downloads", page: Downloads },
};
