import {
  type Component,
  createEffect,
  createSignal,
  onCleanup,
  Show,
  on as track,
  untrack,
} from "solid-js";
import { reconcile } from "solid-js/store";
import { saveSession, session, setSession, setTabs, tabs, workspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { NeedsTrust } from "./NeedsTrust";
import { reviewTick } from "./review-state";

/** Runs the project and shows it as an ordinary, unprivileged page. */
export function PreviewPane(props: { browser: Component<{ tabId: string }> }) {
  const [tabId, setTabId] = createSignal<string | null>(null);
  const [status, setStatus] = createSignal<"idle" | "starting" | "running">("idle");
  const [error, setError] = createSignal<string | null>(null);
  const [command, setCommand] = createSignal("");

  const start = async () => {
    const id = workspace()?.id;
    if (!id) return;
    setStatus("starting");
    setError(null);
    try {
      const url = await call("preview_start", { workspaceId: id, command: command() || null });
      const old = untrack(tabId) ?? tabs.find((t) => t.url === session.previewUrl)?.id;
      if (old) await call("tab_close", { id: old }).catch(() => {});
      const tab = await call("tab_create", { workspaceId: id, url });
      const list = await call("tab_list", { workspaceId: id });
      if (workspace()?.id !== id) return void call("preview_stop", { workspaceId: id });
      setTabs(reconcile(list, { key: "id" }));
      setSession("previewUrl", url);
      saveSession();
      setTabId(tab.id);
      setStatus("running");
    } catch (e) {
      setStatus("idle");
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const stop = async () => {
    const id = workspace()?.id;
    const tab = tabId();
    setTabId(null);
    setStatus("idle");
    if (tab) await call("tab_close", { id: tab }).catch(() => {});
    if (!id) return;
    await call("preview_stop", { workspaceId: id });
    setTabs(reconcile(await call("tab_list", { workspaceId: id }), { key: "id" }));
  };
  const reload = () => {
    const id = tabId();
    if (id) void call("browser_reload", { id }).catch(() => {});
  };

  createEffect(track(reviewTick, reload, { defer: true }));
  createEffect(
    track(
      () => workspace()?.id,
      (_id, previous) => {
        if (previous) void call("preview_stop", { workspaceId: previous }).catch(() => {});
        setTabId(null);
        setStatus("idle");
      },
    ),
  );
  onCleanup(() => {
    if (tabId()) void stop().catch(() => {});
  });

  return (
    <section class="build-fill" aria-label="Preview">
      <Show
        when={workspace()?.trusted}
        fallback={<NeedsTrust reason="The preview runs this project's own code." />}
      >
        <header class="build-head">
          <h2>Preview</h2>
          <Show
            when={status() === "running"}
            fallback={
              <>
                <input
                  aria-label="Preview command"
                  placeholder="Serve files, or a command such as npm run dev"
                  value={command()}
                  onInput={(e) => setCommand(e.currentTarget.value)}
                  onKeyDown={(e) => e.key === "Enter" && void start()}
                />
                <button
                  type="button"
                  class="build-primary"
                  disabled={status() === "starting"}
                  onClick={() => void start()}
                >
                  {status() === "starting" ? "Starting…" : "Start preview"}
                </button>
              </>
            }
          >
            <span class="build-branch">{session.previewUrl}</span>
            <button type="button" class="build-link" onClick={reload}>
              Reload
            </button>
            <button type="button" class="build-link" onClick={() => void stop()}>
              Stop
            </button>
          </Show>
        </header>
        <Show when={error()}>
          <p role="alert" class="build-notice">
            {error()}
          </p>
        </Show>
        <Show
          when={tabId()}
          keyed
          fallback={<div class="build-empty">See your project running here.</div>}
        >
          {(id) => <props.browser tabId={id} />}
        </Show>
      </Show>
    </section>
  );
}
