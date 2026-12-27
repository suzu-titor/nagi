/** Web servers of the projects, found by themselves for as long as this is on screen. */
import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { DevServer } from "../../lib/commands/servers";
import { call } from "../../lib/ipc";
import { Icon, IconButton, showToast } from "../../ui";
import { inWords } from "../conversation/message";
import { devServers, setDevServers } from "../shell/tools";

const AGAIN = 3_000;

const portOf = (url: string): number | null => {
  try {
    const { port, protocol } = new URL(url);
    return Number(port) || (protocol === "https:" ? 443 : 80);
  } catch {
    return null;
  }
};
const hostOf = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

export function DevServers(props: { workspaceId: string; onOpenUrl: (url: string) => void }) {
  const [found, setFound] = createStore<{ list: DevServer[] }>({ list: [] });
  const [stopping, setStopping] = createSignal<number | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asked = 0;

  const look = async (): Promise<void> => {
    clearTimeout(timer);
    asked += 1;
    const mine = asked;
    if (!document.hidden) {
      const now = await call("servers_list", { workspaceId: props.workspaceId }).catch(() => null);
      if (mine !== asked) return;
      if (now) {
        // What a terminal wrote outlives the server, so it goes when the server does.
        const gone = found.list.filter((s) => !now.some((n) => n.port === s.port));
        if (gone.length) {
          setDevServers((all) => all.filter((s) => !gone.some((g) => g.port === portOf(s.url))));
        }
        setFound("list", reconcile(now, { key: "port" }));
      }
    }
    timer = setTimeout(() => void look(), AGAIN);
  };
  createEffect(on([() => props.workspaceId, () => devServers().length], () => void look()));
  onCleanup(() => {
    asked += 1;
    clearTimeout(timer);
  });

  /** Written by a terminal, but not known by its port: one behind a secure address, say. */
  const written = () =>
    devServers().filter((s) => !found.list.some((f) => f.port === portOf(s.url)));
  const stop = async (port: number) => {
    setStopping(port);
    try {
      await call("servers_stop", { port });
      await look();
    } catch (e) {
      showToast(inWords(e), { error: true });
    } finally {
      setStopping(null);
    }
  };

  return (
    <Show when={found.list.length + written().length > 0}>
      <section class="bf-details-group" aria-label="Dev servers">
        <div class="bf-details-label">Dev servers</div>
        <For each={found.list}>
          {(server) => (
            <div class="bf-details-split-row">
              <button
                type="button"
                class="bf-details-row bf-details-action"
                aria-label={`Open ${hostOf(server.url)} of ${server.project}`}
                title={server.program}
                onClick={() => props.onOpenUrl(server.url)}
              >
                <Icon name="globe" size={14} />
                <span class="bf-details-text">{hostOf(server.url)}</span>
                <span class="bf-details-meta bf-details-project">{server.project}</span>
              </button>
              <Show when={server.ours}>
                <IconButton
                  icon="stop"
                  size={12}
                  label={`Stop ${hostOf(server.url)}`}
                  disabled={stopping() === server.port}
                  onClick={() => void stop(server.port)}
                />
              </Show>
            </div>
          )}
        </For>
        <For each={written()}>
          {(server) => (
            <button
              type="button"
              class="bf-details-row bf-details-action"
              onClick={() => props.onOpenUrl(server.url)}
            >
              <Icon name="globe" size={14} />
              <span class="bf-details-text">{hostOf(server.url)}</span>
              <span class="bf-details-meta">Open</span>
            </button>
          )}
        </For>
      </section>
    </Show>
  );
}
