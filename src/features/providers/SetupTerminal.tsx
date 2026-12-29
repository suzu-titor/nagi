/**
 * Compact embedded terminal view for running an official provider's sign-in or
 * user-level installer inside Nagi, then automatically re-checking readiness.
 */
import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import type { AgentProvider } from "../../lib/contracts";
import { AppError, call, on } from "../../lib/ipc";
import { Button, reducedMotion } from "../../ui";

export function SetupTerminal(props: {
  provider: AgentProvider;
  action: "install" | "login";
  onDone: (ok: boolean) => void;
  onClose: () => void;
}) {
  let host!: HTMLDivElement;
  const [sessionId, setSessionId] = createSignal<string | null>(null);
  const [command, setCommand] = createSignal("");
  const [url, setUrl] = createSignal<string | null>(null);
  const [running, setRunning] = createSignal(true);
  const [status, setStatus] = createSignal<string>(
    props.action === "install"
      ? `Installing ${props.provider.name}…`
      : `Signing in to ${props.provider.name}…`,
  );
  const [plainOutput, setPlainOutput] = createSignal("");
  const [fallback, setFallback] = createSignal(false);

  let term: Terminal | null = null;
  let fit: FitAddon | null = null;
  let observer: ResizeObserver | null = null;
  let stops: (() => void)[] = [];
  let disposed = false;

  onCleanup(() => {
    disposed = true;
    observer?.disconnect();
    for (const off of stops) off();
    const id = sessionId();
    if (id && running()) {
      void call("provider_setup_cancel", { sessionId: id }).catch(() => {});
    }
    term?.dispose();
  });

  const stop = () => {
    const id = sessionId();
    if (id && running()) {
      void call("provider_setup_cancel", { sessionId: id }).catch(() => {});
    }
    props.onClose();
  };

  const openPage = () => {
    const link = url();
    if (!link) return;
    void call("provider_open_url", { provider: props.provider.id, url: link }).catch(() => {});
  };

  onMount(async () => {
    stops = await Promise.all([
      on("provider-setup:data", (e) => {
        if (e.sessionId !== sessionId()) return;
        if (term && !fallback()) term.write(e.data);
        else setPlainOutput((prev) => (prev + e.data).slice(-12_000));
      }),
      on("provider-setup:url", (e) => {
        if (e.sessionId !== sessionId()) return;
        setUrl(e.url);
      }),
      on("provider-setup:exit", (e) => {
        if (e.sessionId !== sessionId()) return;
        setRunning(false);
        setStatus(
          e.ok
            ? props.action === "install"
              ? `${props.provider.name} finished installing. Checking status…`
              : "Sign-in finished. Checking status…"
            : `Stopped with exit code ${e.code ?? "unknown"}.`,
        );
        props.onDone(e.ok);
      }),
    ]);

    if (disposed) {
      for (const off of stops) off();
      stops = [];
      return;
    }

    let cols = 72;
    let rows = 10;
    try {
      const css = getComputedStyle(document.documentElement);
      const get = (name: string) => css.getPropertyValue(name).trim();
      term = new Terminal({
        cols,
        rows,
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
      fit = new FitAddon();
      term.loadAddon(fit);
      term.open(host);
      fit.fit();
      cols = Math.max(40, term.cols || cols);
      rows = Math.max(6, term.rows || rows);
      term.onData((data) => {
        const id = sessionId();
        if (id && running())
          void call("provider_setup_write", { sessionId: id, data }).catch(() => {});
      });
      observer = new ResizeObserver(() => {
        if (disposed || !fit || !term || host.clientWidth < 40) return;
        fit.fit();
        const id = sessionId();
        if (id && running()) {
          void call("provider_setup_resize", {
            sessionId: id,
            cols: term.cols,
            rows: term.rows,
          }).catch(() => {});
        }
      });
      observer.observe(host);
    } catch {
      setFallback(true);
    }

    try {
      const started = await call("provider_setup_start", {
        provider: props.provider.id,
        action: props.action,
        cols,
        rows,
      });
      if (disposed) {
        void call("provider_setup_cancel", { sessionId: started.sessionId }).catch(() => {});
        return;
      }
      setSessionId(started.sessionId);
      setCommand(started.command);
    } catch (cause) {
      setRunning(false);
      setStatus(
        cause instanceof AppError
          ? cause.message
          : `Could not start ${props.action === "install" ? "installer" : "sign-in"}.`,
      );
    }
  });

  return (
    <section class="pr-term" aria-label={`${props.provider.name} setup`}>
      <div class="pr-term-head">
        <span class="pr-term-status" role="status">
          {status()}
        </span>
        <Show when={command()}>
          <code class="pr-cmd-inline">{command()}</code>
        </Show>
      </div>
      <Show when={url()}>
        {(link) => (
          <div class="pr-term-url">
            <span>Complete sign-in in the official browser page, then return here.</span>
            <Button kind="primary" onClick={openPage}>
              Open sign-in page
            </Button>
            <span class="ui-hidden">{link()}</span>
          </div>
        )}
      </Show>
      <div ref={host} class="pr-term-host" hidden={fallback()} />
      <Show when={fallback()}>
        <pre class="pr-term-plain">{plainOutput() || "Waiting for output…"}</pre>
      </Show>
      <div class="pr-term-actions">
        <Button kind="quiet" onClick={stop}>
          {running() ? "Cancel" : "Close"}
        </Button>
      </div>
    </section>
  );
}
