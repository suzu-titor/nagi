/**
 * Runs the official installer of a provider. One line says how it goes. What the installer itself
 * writes is behind "Details", where it can also be answered, should it ask something.
 */
import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { createSignal, createUniqueId, onCleanup, onMount, Show } from "solid-js";
import type { AgentProvider } from "../../lib/contracts";
import { Button, reducedMotion } from "../../ui";
import { useSetup } from "./setup-session";

export function SetupTerminal(props: {
  provider: AgentProvider;
  onDone: (ok: boolean) => void;
  onClose: () => void;
}) {
  let host!: HTMLDivElement;
  const id = createUniqueId();
  const [stage, setStage] = createSignal<"running" | "done" | "failed">("running");
  const [why, setWhy] = createSignal("");
  const [details, setDetails] = createSignal(false);
  let term: Terminal | null = null;
  let observer: ResizeObserver | null = null;

  onMount(() => {
    const css = getComputedStyle(document.documentElement);
    const get = (name: string) => css.getPropertyValue(name).trim();
    try {
      const made = new Terminal({
        cols: 72,
        rows: 10,
        minimumContrastRatio: 4.5,
        fontFamily: '"JetBrains Mono Variable", Consolas, monospace',
        fontSize: 12,
        cursorBlink: !reducedMotion(),
        scrollback: 1000,
        theme: {
          background: get("--field") || "#eeeeec",
          foreground: get("--ink") || "#181818",
          cursor: get("--ink") || "#181818",
          selectionBackground: get("--selection") || "rgba(24,24,24,0.16)",
        },
      });
      const fit = new FitAddon();
      made.loadAddon(fit);
      made.open(host);
      made.onData((data) => session.write(data));
      // It has a size only while its details are open.
      observer = new ResizeObserver(() => {
        if (host.clientWidth < 40) return;
        fit.fit();
        session.resize(made.cols, made.rows);
      });
      observer.observe(host);
      term = made;
    } catch {
      term = null;
    }
  });
  onCleanup(() => {
    observer?.disconnect();
    term?.dispose();
  });

  const session = useSetup(props.provider, "install", {
    data: (words) => term?.write(words),
    exit: (e) => {
      setStage(e.ok ? "done" : "failed");
      // What went wrong is in there.
      if (!e.ok) setDetails(true);
      props.onDone(e.ok);
    },
    failed: (words) => {
      setWhy(words);
      setStage("failed");
    },
  });
  const said = () => {
    if (stage() === "running") return `Installing ${props.provider.name}. This can take a minute.`;
    if (stage() === "done") return `${props.provider.name} is installed. Looking for it…`;
    return why() || `${props.provider.name} could not be installed.`;
  };

  return (
    <section class="pr-sign" aria-label={`Install ${props.provider.name}`}>
      <div class="pr-sign-line">
        <Show when={stage() !== "failed"}>
          <span class="pr-wait" aria-hidden="true" />
        </Show>
        <p role="status">{said()}</p>
      </div>
      <div ref={host} id={id} class="pr-term-host" hidden={!details()} />
      <div class="pr-sign-actions">
        <Button aria-expanded={details()} aria-controls={id} onClick={() => setDetails((v) => !v)}>
          {details() ? "Hide details" : "Details"}
        </Button>
        <Button kind="quiet" onClick={props.onClose}>
          {stage() === "running" ? "Cancel" : "Close"}
        </Button>
      </div>
    </section>
  );
}
