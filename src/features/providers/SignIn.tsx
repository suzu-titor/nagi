/**
 * Signing in: the provider's own page opens in a window, and Nagi notices when it is done. The
 * person types nothing here, unless that page gives them a code.
 */
import { createSignal, createUniqueId, Match, Show, Switch } from "solid-js";
import type { AgentProvider } from "../../lib/contracts";
import { Button } from "../../ui";
import { accountName } from "./names";
import { useSetup } from "./setup-session";

type Stage = "opening" | "page" | "checking" | "closed" | "failed";

export function SignIn(props: {
  provider: AgentProvider;
  /** It is signed in. Comes back when Nagi has looked again. */
  onDone: () => Promise<boolean>;
  onClose: () => void;
}) {
  const field = createUniqueId();
  const [stage, setStage] = createSignal<Stage>("opening");
  const [outside, setOutside] = createSignal(false);
  const [coded, setCoded] = createSignal(false);
  const [code, setCode] = createSignal("");
  const [why, setWhy] = createSignal("");
  const name = () => accountName(props.provider);

  const failed = (words: string) => {
    setWhy(words);
    setStage("failed");
  };
  const session = useSetup(props.provider, "login", {
    page: (e) => {
      setOutside(!e.shown);
      setCoded(e.code);
      setStage("page");
      // Without a window of its own the usual browser has to do.
      if (!e.shown) session.show(true);
    },
    exit: (e) => {
      if (e.closed) return setStage("closed");
      if (!e.ok) return failed(e.said);
      setStage("checking");
      void props.onDone().then((connected) => {
        if (!connected) failed("");
      });
    },
    failed,
  });
  const again = () => {
    setStage("opening");
    setOutside(false);
    setCoded(false);
    setCode("");
    setWhy("");
    void session.again();
  };
  const elsewhere = () => {
    setOutside(true);
    session.show(true);
  };
  const send = (e: SubmitEvent) => {
    e.preventDefault();
    if (code().trim()) session.write(`${code().trim()}\r`);
  };

  return (
    <section class="pr-sign" aria-label={`Sign in to ${name()}`}>
      <div class="pr-sign-line">
        <Show when={stage() !== "closed" && stage() !== "failed"}>
          <span class="pr-wait" aria-hidden="true" />
        </Show>
        <p role="status">
          <Switch>
            <Match when={stage() === "opening"}>Opening the sign-in page of {name()}…</Match>
            <Match when={stage() === "page" && outside()}>
              Sign in in your browser. Nagi notices when you are done.
            </Match>
            <Match when={stage() === "page"}>
              Sign in in the window that opened. Nagi notices when you are done.
            </Match>
            <Match when={stage() === "checking"}>You are signed in. Connecting {name()}…</Match>
            <Match when={stage() === "closed"}>
              The window was closed before the sign-in was finished.
            </Match>
            <Match when={stage() === "failed"}>The sign-in to {name()} did not work.</Match>
          </Switch>
        </p>
      </div>
      <Show when={stage() === "page" && coded()}>
        <form class="pr-code" onSubmit={send}>
          <label for={field}>If the page shows you a code, paste it here</label>
          <input
            id={field}
            class="ui-field"
            autocomplete="off"
            spellcheck={false}
            value={code()}
            onInput={(e) => setCode(e.currentTarget.value)}
          />
          <Button type="submit" disabled={!code().trim()}>
            Continue
          </Button>
        </form>
      </Show>
      <Show when={stage() === "failed" && why()}>
        <details class="pr-why">
          <summary>What {props.provider.name} said</summary>
          <pre>{why()}</pre>
        </details>
      </Show>
      <div class="pr-sign-actions">
        <Show when={stage() === "page"}>
          <Show when={!outside()}>
            <Button onClick={() => session.show(false)}>Show the window</Button>
          </Show>
          <Button kind="quiet" onClick={elsewhere}>
            {outside() ? "Open the page again" : "Use my browser instead"}
          </Button>
        </Show>
        <Show when={stage() === "closed" || stage() === "failed"}>
          <Button kind="primary" onClick={again}>
            Try again
          </Button>
        </Show>
        <Show when={stage() !== "checking"}>
          <Button kind="quiet" onClick={props.onClose}>
            Cancel
          </Button>
        </Show>
      </div>
    </section>
  );
}
