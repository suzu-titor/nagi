import { createSignal, Show } from "solid-js";
import type { PullRequest as Pull } from "../../lib/commands/build";
import { call } from "../../lib/ipc";
import { Button, Dialog } from "../../ui";

/** Create a pull request with the person's GitHub CLI. */
export function PullRequestDialog(props: {
  threadId: string;
  reason: string | null;
  existing: Pull | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [title, setTitle] = createSignal(props.existing?.title ?? "");
  const [body, setBody] = createSignal("");
  const [base, setBase] = createSignal("");
  const [draft, setDraft] = createSignal(false);
  const [said, setSaid] = createSignal<string | null>(props.reason);
  const [busy, setBusy] = createSignal(false);
  const create = async () => {
    setBusy(true);
    setSaid(null);
    try {
      await call("git_create_pull_request", {
        threadId: props.threadId,
        title: title(),
        body: body(),
        base: base().trim() || null,
        draft: draft(),
      });
      props.onDone();
      props.onClose();
    } catch (e) {
      setSaid(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      title="Pull request"
      onClose={props.onClose}
      footer={
        <Button
          kind="primary"
          onClick={() => void create()}
          disabled={busy() || !!props.reason || !title().trim()}
        >
          Create pull request
        </Button>
      }
    >
      <Show when={props.existing}>
        {(pr) => (
          <p>
            #{pr().number} {pr().title} is {pr().state}. {pr().checks.passed} passed,{" "}
            {pr().checks.failed} failed, {pr().checks.running} running.
          </p>
        )}
      </Show>
      <label class="git-field">
        Title
        <input
          aria-label="Pull request title"
          value={title()}
          onInput={(e) => setTitle(e.currentTarget.value)}
        />
      </label>
      <label class="git-field">
        Description
        <textarea
          aria-label="Pull request description"
          value={body()}
          onInput={(e) => setBody(e.currentTarget.value)}
        />
      </label>
      <label class="git-field">
        Base
        <input
          aria-label="Base branch"
          placeholder="The default branch"
          value={base()}
          onInput={(e) => setBase(e.currentTarget.value)}
        />
      </label>
      <label class="git-check">
        <input
          type="checkbox"
          checked={draft()}
          onChange={(e) => setDraft(e.currentTarget.checked)}
        />
        Draft
      </label>
      <Show when={said()}>
        <p role="alert">{said()}</p>
      </Show>
    </Dialog>
  );
}
