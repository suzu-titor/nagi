import type { Component } from "solid-js";
import type { Arrival } from "../../lib/app-state";
import type { Workspace } from "../../lib/contracts";
import type { ConversationProps } from "../conversation";

type Work = unknown;

export interface NotebookPaneProps {
  /** The notebook covers the page instead of sitting beside it. */
  full: boolean;
  onFull: (full: boolean) => void;
  /** Hides the notebook, where there is something behind it. */
  onClose?: () => void;
  onOpenUrl: (url: string) => void;
  /** Continues in Build with what the notebook prepared. */
  onBuild: () => void;
}

/** What the shell decides about a conversation. The app adds the rest. */
export type ConversationPaneProps = Pick<
  ConversationProps,
  "compact" | "pageId" | "onOpenUrl" | "onTrust" | "onBuild" | "onPreview"
>;

export interface ShellPanes {
  /** Mounted only while its page is on screen, so unmounting must hide the native surface. */
  browser: Component<{ tabId: string }>;
  preview: Component;
  /** These stay mounted, hidden, once opened, so a running task keeps its output. */
  notebook: Component<NotebookPaneProps>;
  conversation: Component<ConversationPaneProps>;
  /** Research's home, a source or a comparison, where the page would be. */
  research: Component<{ onBuild: () => void }>;
  /** Research's own part of the sidebar. */
  researchList: Component;
  changes: Component;
  files: Component;
  editor: Component;
  terminal: Component;
}

export interface ShellActions {
  /** Creates a tab and makes it active. Opens the new tab page without a url. */
  newTab: (url?: string) => Work;
  closeTab: (id: string) => Work;
  /** The tab closed last, or the one with this id. */
  reopenTab: (id?: string) => Work;
  /** Makes a tab the active one. The shell handles the second pane itself. */
  selectTab: (id: string) => Work;
  /** Typed text: an address or words to search for. */
  navigateInput: (text: string, tabId: string | null) => Work;
  back: (tabId: string) => Work;
  forward: (tabId: string) => Work;
  reload: (tabId: string) => Work;
  stop: (tabId: string) => Work;
  /** Adds or removes the page's bookmark. The shell reloads its list afterwards. */
  toggleBookmark: (tabId: string) => Work;
  /** Keeps the page's selected passage in the notebook. */
  keepSelection: (tabId: string) => Work;
  /** `at` is where in it to arrive. Without it everything is as it was left there. */
  openWorkspace: (target: Workspace, at?: Arrival) => Work;
  closeWorkspace: () => Work;
  setTabPinned: (id: string, pinned: boolean) => Work;
}
