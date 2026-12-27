import { createSignal, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { BuildPlan } from "../../lib/commands/build";
import { call } from "../../lib/ipc";
import { Icon, showToast } from "../../ui";
import { MarkdownText } from "../markdown";

/** Plans longer than this fold until expanded. */
const FOLD_LENGTH = 560;

/**
 * A proposed plan from the agent. Can be expanded, copied, downloaded as Markdown,
 * or saved into the project folder.
 */
export function PlanCard(props: {
  plan: BuildPlan;
  onOpenUrl: (url: string) => void;
  onOpenFile?: (path: string, line: number | null) => void;
}) {
  const long = () => props.plan.text.length > FOLD_LENGTH;
  const [expanded, setExpanded] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [copied, setCopied] = createSignal(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.plan.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1_500);
      showToast("Copied plan");
    } catch {
      showToast("Couldn't copy. Select the text and press Ctrl+C.", { error: true });
    }
  };

  const download = () => {
    const blob = new Blob([props.plan.text], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "plan.md";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  };

  const saveToWorkspace = async () => {
    const ws = workspace();
    if (!ws?.path || !ws.trusted || saving()) return;
    setSaving(true);
    try {
      const existing = await call("file_read", { workspaceId: ws.id, path: "PLAN.md" }).catch(
        () => null,
      );
      if (!existing) {
        await call("file_create", { workspaceId: ws.id, path: "PLAN.md", folder: false }).catch(
          () => null,
        );
      }
      const after = existing ?? (await call("file_read", { workspaceId: ws.id, path: "PLAN.md" }));
      await call("file_write", {
        workspaceId: ws.id,
        path: "PLAN.md",
        text: props.plan.text,
        baseHash: after.hash,
      });
      showToast("Saved to PLAN.md");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Couldn't save PLAN.md.", { error: true });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      class="wk-plan"
      aria-label="Proposed plan"
      data-folded={long() && !expanded() ? "" : undefined}
    >
      <header class="wk-plan-head">
        <span class="wk-plan-title">
          <Icon name="file" size={14} />
          Proposed plan
        </span>
        <div class="wk-plan-acts">
          <Show when={long()}>
            <button
              type="button"
              class="wk-plan-btn"
              aria-expanded={expanded()}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded() ? "Collapse" : "Expand"}
            </button>
          </Show>
          <button type="button" class="wk-plan-btn" onClick={() => void copy()}>
            <Icon name={copied() ? "check" : "copy"} size={13} />
            {copied() ? "Copied" : "Copy"}
          </button>
          <button type="button" class="wk-plan-btn" onClick={download}>
            <Icon name="download" size={13} />
            Download
          </button>
          <Show when={workspace()?.path && workspace()?.trusted}>
            <button
              type="button"
              class="wk-plan-btn"
              disabled={saving()}
              onClick={() => void saveToWorkspace()}
            >
              Save to project
            </button>
          </Show>
        </div>
      </header>
      <div class="wk-plan-body">
        <MarkdownText
          class="cv-text"
          source={props.plan.text}
          onOpenUrl={props.onOpenUrl}
          onOpenFile={props.onOpenFile}
          code
        />
      </div>
      <Show when={long() && !expanded()}>
        <div class="wk-plan-fade">
          <button type="button" class="wk-plan-more" onClick={() => setExpanded(true)}>
            Expand plan
          </button>
        </div>
      </Show>
    </section>
  );
}
