import { createSignal, onCleanup, onMount, Show } from "solid-js";
import type { DefaultBrowserStatus } from "../../lib/commands/system";
import { call } from "../../lib/ipc";
import { Button, showToast } from "../../ui";
import { attempt } from "../shell/data";
import { Row } from "./parts";

/** Whether Windows opens links in Nagi. Only Windows can make it so, and the person asks it. */
export function DefaultBrowser() {
  const [status, setStatus] = createSignal<DefaultBrowserStatus | null>(null);
  const refresh = () =>
    void call("default_browser_status")
      .then(setStatus)
      .catch(() => setStatus(null));
  onMount(() => {
    refresh();
    // Back from Windows Settings, the answer may have changed.
    addEventListener("focus", refresh);
    onCleanup(() => removeEventListener("focus", refresh));
  });

  const choose = () =>
    void attempt("Couldn't ask Windows", async () => {
      setStatus(await call("default_browser_register"));
      await call("default_browser_open_settings");
      showToast("In Windows Settings, choose Nagi for HTTP and HTTPS.");
    });
  const leave = () =>
    void attempt("Couldn't take Nagi off the list", async () => {
      setStatus(await call("default_browser_unregister"));
    });
  const note = () => {
    const now = status();
    if (!now) return "Windows did not answer.";
    if (now.isDefault) return "Nagi opens links from other programs.";
    return now.registered
      ? "Another browser is the default. Choose Nagi for HTTP and HTTPS in Windows Settings."
      : "Links from other programs open in another browser.";
  };

  return (
    <Row label="Default browser" also="windows links http https" note={note()}>
      <Show when={status()}>
        {(now) => (
          <>
            <Show when={now().registered}>
              <Button kind="quiet" onClick={leave}>
                Take off Windows' list
              </Button>
            </Show>
            <Show when={!now().isDefault} fallback={<span class="se-state">Default</span>}>
              <Button onClick={choose}>Make default</Button>
            </Show>
          </>
        )}
      </Show>
    </Row>
  );
}
