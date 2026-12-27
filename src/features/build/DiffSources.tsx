import { For } from "solid-js";
import type { Commit, DiffSource } from "../../lib/commands/build";

const label = (source: DiffSource) => {
  if (source.kind === "uncommitted") return "Uncommitted";
  if (source.kind === "run") return "This message";
  if (source.kind === "base") return "Against base";
  return "One commit";
};

/** Which changes the diff shows. */
export function DiffSources(props: {
  source: DiffSource;
  commits: Commit[];
  runId: string | null;
  base: string | null;
  onChange: (source: DiffSource) => void;
}) {
  return (
    <div class="diff-sources">
      <label>
        Show
        <select
          class="ui-select"
          aria-label="Which changes"
          value={props.source.kind === "commit" ? `commit:${props.source.hash}` : props.source.kind}
          onChange={(e) => {
            const v = e.currentTarget.value;
            if (v === "uncommitted") props.onChange({ kind: "uncommitted" });
            else if (v === "run" && props.runId)
              props.onChange({ kind: "run", runId: props.runId });
            else if (v === "base") props.onChange({ kind: "base", base: props.base });
            else if (v.startsWith("commit:")) props.onChange({ kind: "commit", hash: v.slice(7) });
          }}
        >
          <option value="uncommitted">Uncommitted</option>
          {props.runId ? <option value="run">This message</option> : null}
          <option value="base">Against base</option>
          <For each={props.commits}>
            {(c) => <option value={`commit:${c.hash}`}>{c.subject}</option>}
          </For>
        </select>
      </label>
      <span class="diff-source-now">{label(props.source)}</span>
    </div>
  );
}
