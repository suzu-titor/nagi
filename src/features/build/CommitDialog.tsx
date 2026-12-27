import { createSignal, Show } from "solid-js";
import { call } from "../../lib/ipc";
import { Button, Dialog } from "../../ui";

/** Write a message and commit. Hooks run, and what they say is shown. */
export function CommitDialog(props: { threadId: string; onClose: () => void; onDone: () => void }) {
  const [message, setMessage] = createSignal("");
  const [said, setSaid] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const write = async () => {
    setBusy(true);
    try {
      setMessage(await call("git_write_message", { threadId: props.threadId, paths: null }));
    } catch (e) {
      setSaid(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const commit = async (andPush: boolean) => {
    setBusy(true);
    setSaid(null);
    try {
      const done = await call("git_commit", {
        threadId: props.threadId,
        message: message(),
        paths: null,
      });
      if (done.said) setSaid(done.said);
      if (andPush) {
        const pushed = await call("git_push", { threadId: props.threadId });
        if (pushed) setSaid(pushed);
      }
      props.onDone();
      if (!done.said) props.onClose();
    } catch (e) {
      setSaid(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      title="Commit"
      onClose={props.onClose}
      footer={
        <>
          <Button kind="quiet" onClick={() => void write()} disabled={busy()}>
            Write a message
          </Button>
          <Button
            kind="plain"
            onClick={() => void commit(false)}
            disabled={busy() || !message().trim()}
          >
            Commit
          </Button>
          <Button
            kind="primary"
            onClick={() => void commit(true)}
            disabled={busy() || !message().trim()}
          >
            Commit and push
          </Button>
        </>
      }
    >
      <label class="git-field">
        Message
        <textarea
          aria-label="Commit message"
          value={message()}
          onInput={(e) => setMessage(e.currentTarget.value)}
          autofocus
        />
      </label>
      <Show when={said()}>
        <pre class="git-said" role="status">
          {said()}
        </pre>
      </Show>
    </Dialog>
  );
}
