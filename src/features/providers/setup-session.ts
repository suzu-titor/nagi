/**
 * One install or sign-in, from the start to its end. What the core says of it can come before the
 * answer that names it, so early words wait for their name.
 */
import { onCleanup, onMount } from "solid-js";
import type { AgentProvider, Events } from "../../lib/contracts";
import { AppError, call, on } from "../../lib/ipc";

type Said = {
  [K in "provider-setup:data" | "provider-setup:page" | "provider-setup:exit"]: {
    name: K;
    event: Events[K];
  };
}["provider-setup:data" | "provider-setup:page" | "provider-setup:exit"];

export interface SetupHears {
  data?: (words: string) => void;
  page?: (event: Events["provider-setup:page"]) => void;
  exit: (event: Events["provider-setup:exit"]) => void;
  /** It could not even start. */
  failed: (why: string) => void;
}

export function useSetup(
  provider: AgentProvider,
  action: "install" | "login",
  hears: SetupHears,
  size = () => ({ cols: 72, rows: 10 }),
) {
  let id: string | null = null;
  let over = false;
  let gone = false;
  let early: Said[] = [];
  let stops: (() => void)[] = [];

  const hear = (said: Said) => {
    if (id === null) {
      early.push(said);
      return;
    }
    if (said.event.sessionId !== id || over) return;
    if (said.name === "provider-setup:data") hears.data?.(said.event.data);
    else if (said.name === "provider-setup:page") hears.page?.(said.event);
    else {
      over = true;
      hears.exit(said.event);
    }
  };
  const cancel = (sessionId: string | null) => {
    if (sessionId) void call("provider_setup_cancel", { sessionId }).catch(() => {});
  };

  const start = async () => {
    id = null;
    over = false;
    early = [];
    try {
      const started = await call("provider_setup_start", {
        provider: provider.id,
        action,
        ...size(),
      });
      if (gone) return cancel(started.sessionId);
      id = started.sessionId;
      const waited = early;
      early = [];
      waited.forEach(hear);
    } catch (cause) {
      over = true;
      const plain = `Nagi could not start the ${action === "install" ? "installer" : "sign-in"}.`;
      hears.failed(cause instanceof AppError ? cause.message : plain);
    }
  };

  onMount(async () => {
    stops = await Promise.all([
      on("provider-setup:data", (event) => hear({ name: "provider-setup:data", event })),
      on("provider-setup:page", (event) => hear({ name: "provider-setup:page", event })),
      on("provider-setup:exit", (event) => hear({ name: "provider-setup:exit", event })),
    ]);
    if (gone) for (const off of stops) off();
    else await start();
  });
  onCleanup(() => {
    gone = true;
    for (const off of stops) off();
    if (!over) cancel(id);
  });

  const run = (work: (sessionId: string) => Promise<unknown>) => {
    if (id && !over) void work(id).catch(() => {});
  };
  return {
    again: start,
    write: (data: string) => run((sessionId) => call("provider_setup_write", { sessionId, data })),
    resize: (cols: number, rows: number) =>
      run((sessionId) => call("provider_setup_resize", { sessionId, cols, rows })),
    show: (outside: boolean) =>
      run((sessionId) => call("provider_setup_page", { sessionId, outside })),
  };
}
