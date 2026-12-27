import type { AgentProvider } from "../../lib/contracts";

/**
 * A small sign for each assistant, so a row can be told apart at a glance. They are
 * Nagi's own drawings, not anyone's logo, and the name is always written nearby.
 */
const MARKS: Record<AgentProvider["id"], string> = {
  claude: "M8 2.8v10.4M3.5 5.4l9 5.2M12.5 5.4l-9 5.2",
  codex: "m3.2 4.6 3.4 3.4-3.4 3.4M8.4 11.8h4.4",
  grok: "M12.2 5.2A5 5 0 1 0 12.8 9.4M5.2 10.8l7.6-7.6",
  gemini:
    "M8 2.6c.5 3.2 2.2 4.9 5.4 5.4-3.2.5-4.9 2.2-5.4 5.4-.5-3.2-2.2-4.9-5.4-5.4 3.2-.5 4.9-2.2 5.4-5.4z",
  kimi: "M12.6 9.6A5.2 5.2 0 1 1 6.4 3.4a4.2 4.2 0 0 0 6.2 6.2z",
};
/** One that Nagi cannot ask, in a conversation from another program. */
const OTHER = "M8 3.4a4.6 4.6 0 1 0 0 9.2 4.6 4.6 0 0 0 0-9.2z";

export function ProviderMark(props: { id: AgentProvider["id"] }) {
  return (
    <svg class="cv-mark" viewBox="0 0 16 16" aria-hidden="true">
      <path d={MARKS[props.id] ?? OTHER} />
    </svg>
  );
}
