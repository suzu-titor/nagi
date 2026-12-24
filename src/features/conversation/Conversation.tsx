import type { PageSource } from "../../lib/contracts";
import { Composer } from "./Composer";

export interface ConversationProps {
  /** Beside a page. Otherwise it has the width of the window. */
  compact: boolean;
  /** The page beside the conversation, if there is one. */
  pageId: string | null;
  onOpenUrl: (url: string) => void;
  /** Opens the question about trusting the project. */
  onTrust: () => void;
  /** Lets the person choose where in the notebook a reply goes. */
  onSaveToNotebook: (request: {
    title: string;
    body: string;
    sources: PageSource[];
  }) => Promise<boolean>;
  /** Continues in Build. The message is already prepared and nothing runs. */
  onBuild: () => void;
  /** Shows a run's proposed files as a page. */
  onPreview: (runId: string) => void;
}

/** The open conversation. Every surface shows this one. */
export function Conversation(props: ConversationProps) {
  return (
    <Composer
      compact={props.compact}
      pageId={props.pageId}
      onOpenUrl={props.onOpenUrl}
      onTrust={props.onTrust}
    />
  );
}
