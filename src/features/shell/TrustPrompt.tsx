import { Show } from "solid-js";
import type { Workspace } from "../../lib/contracts";
import { Button, Dialog } from "../../ui";
import { setTrusted } from "./data";

/** Asks before anything inside a project's folder may run. */
export function TrustPrompt(props: {
  open: boolean;
  workspace: Workspace | null;
  onClose: () => void;
}) {
  return (
    <Show when={props.workspace}>
      {(target) => (
        <Dialog
          open={props.open}
          title={`Trust ${target().name}?`}
          onClose={() => props.onClose()}
          footer={
            <>
              <Button kind="quiet" autofocus onClick={() => props.onClose()}>
                Not now
              </Button>
              <Button
                kind="primary"
                onClick={async () => {
                  // On failure the prompt stays open, with the reason in a message.
                  if (await setTrusted(target(), true)) props.onClose();
                }}
              >
                Trust project
              </Button>
            </>
          }
        >
          <div class="sh-trust">
            <Show when={target().path}>
              <code>{target().path}</code>
            </Show>
            <p>
              Files and tools in this project will be allowed to run on your computer. That includes
              the terminal, the preview server, Git and your assistant, along with any scripts and
              settings the project brings with it.
            </p>
            <p>
              Trust it only if you know where the files came from. Browsing, notes and reading files
              all work without it, and you can stop trusting it from the project menu.
            </p>
          </div>
        </Dialog>
      )}
    </Show>
  );
}
