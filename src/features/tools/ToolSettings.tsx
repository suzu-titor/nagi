import { createEffect, createMemo, createSignal, For, on, onMount, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { FoundTools, ToolServer } from "../../lib/commands/tools";
import { Button, Dialog, Icon, IconButton, openMenu } from "../../ui";
import { ProviderMark } from "../conversation/ProviderMark";
import { loadProviders, providers } from "../conversation/state";
import { Choice, Group, Row } from "../settings/parts";
import { newBuild } from "../t3";
import { BuildSettingsRow } from "../t3/SettingsRow";
import { projects } from "../tasks/state";
import { lineOf } from "./line";
import { ServerDialog } from "./ServerDialog";
import {
  loadServers,
  look,
  remove,
  said,
  servers,
  setEditing,
  test,
  tested,
  toolsOf,
  use,
  usedIn,
} from "./state";
import "./tools.css";

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function Test(props: { of: ToolServer }) {
  const now = () => tested()[props.of.id];
  const works = () => {
    const t = now();
    return t?.state === "works" ? t.tools : null;
  };
  const failed = () => {
    const t = now();
    return t?.state === "failed" ? t.why : null;
  };
  return (
    <div role="status">
      <Show when={now()?.state === "testing"}>
        <p>Starting it to see what it can do…</p>
      </Show>
      <Show when={failed()}>{(why) => <p class="tool-problem">{why()}</p>}</Show>
      <Show when={works()}>
        {(tools) => (
          <Show when={tools().length > 0} fallback={<p>It works, but has no tools.</p>}>
            <details class="tool-more">
              <summary>
                <Icon name="right" size={12} />
                It works, with {count(tools().length, "tool")}
              </summary>
              <p>{tools().join(", ")}</p>
            </details>
          </Show>
        )}
      </Show>
    </div>
  );
}

function ServerRow(props: { server: ToolServer; project: string | null; onRemove: () => void }) {
  const server = () => props.server;
  const menu = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    openMenu(e.currentTarget, `More for ${server().name}`, [
      {
        label: "Test",
        icon: "play",
        disabled: tested()[server().id]?.state === "testing",
        onSelect: () => void test(server().id, props.project),
      },
      { label: "Edit…", icon: "edit", onSelect: () => setEditing(server()) },
      "separator",
      { label: "Remove…", icon: "trash", danger: true, onSelect: props.onRemove },
    ]);
  const on = () => usedIn(server(), props.project);
  return (
    <li class="tool-server" data-setting={`${server().name} ${lineOf(server())}`}>
      <div class="st-name">
        <h4>{server().name}</h4>
        <p class="tool-runs">{lineOf(server())}</p>
        <Show when={server().names.length}>
          <p>With {server().names.join(", ")}</p>
        </Show>
        <Test of={server()} />
      </div>
      <div class="tool-side">
        <input
          class="ui-switch"
          type="checkbox"
          role="switch"
          aria-label={`Builds use ${server().name}`}
          checked={on()}
          aria-checked={on()}
          onChange={(e) => void use(server(), props.project, e.currentTarget.checked)}
        />
        <IconButton icon="more" label={`More for ${server().name}`} onClick={menu} />
      </div>
    </li>
  );
}

function Agent(props: { of: FoundTools }) {
  const name = () =>
    providers()?.find((p) => p.id === props.of.provider)?.name ?? props.of.provider;
  return (
    <section class="tool-agent" aria-label={name()}>
      <h4>
        <ProviderMark id={props.of.provider} />
        {name()}
      </h4>
      <Show when={props.of.problem}>{(why) => <p class="st-note">{why()}</p>}</Show>
      <Show
        when={props.of.servers.length}
        fallback={
          <Show when={!props.of.problem}>
            <p class="st-note">No tool servers.</p>
          </Show>
        }
      >
        <ul>
          <For each={props.of.servers}>
            {(s) => (
              <li data-off={s.on ? undefined : ""}>
                <span>{s.name}</span>
                <span>{s.runs}</span>
                <small>{s.on ? s.source : `${s.source}, off`}</small>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={props.of.skills.length}>
        <details class="tool-more">
          <summary>
            <Icon name="right" size={12} />
            {count(props.of.skills.length, "skill")}
          </summary>
          <ul>
            <For each={props.of.skills}>
              {(s) => (
                <li>
                  <span>{s.name}</span>
                  <span title={s.note}>{s.note}</span>
                  <small>{s.source}</small>
                </li>
              )}
            </For>
          </ul>
        </details>
      </Show>
    </section>
  );
}

/** Tool servers for builds, and what the agents already have in the person's own set-up. */
export function ToolSettings() {
  const start = () => projects().find((p) => p.id === workspace()?.id) ?? projects()[0];
  const [chosen, setChosen] = createSignal<string | null>(start()?.id ?? null);
  const project = createMemo(() => projects().find((p) => p.id === chosen()) ?? null);
  const [removing, setRemoving] = createSignal<ToolServer | null>(null);
  const [asking, setAsking] = createSignal(false);
  const [problem, setProblem] = createSignal<string | null>(null);

  const ask = async (again: boolean) => {
    const at = chosen();
    setAsking(true);
    setProblem(null);
    try {
      await look(at, null, again);
    } catch (e) {
      setProblem(said(e));
    } finally {
      if (at === chosen()) setAsking(false);
    }
  };
  onMount(() => {
    void loadServers().catch((e) => setProblem(said(e)));
    if (!providers()) void loadProviders().catch(() => {});
  });
  createEffect(on(chosen, () => void ask(false)));
  const found = () =>
    (providers() ?? []).flatMap((p) => {
      const one = toolsOf(p.id, chosen());
      return one ? [one] : [];
    });

  return (
    <div class="tools">
      <Show when={projects().length > 1}>
        <Choice
          label="Project"
          note={
            newBuild()
              ? "Shows what the agents have in this project."
              : "What is switched on here counts for this project."
          }
          value={chosen() ?? ""}
          options={projects().map((p) => ({ value: p.id, label: p.name }))}
          set={setChosen}
        />
      </Show>
      <Show
        when={!newBuild()}
        fallback={
          <BuildSettingsRow
            label="Tool servers"
            note="They give builds more to work with, such as a database or an issue tracker. Build keeps them for all projects or for one."
            also="mcp server tool model context protocol add connector integration"
            page="tools"
          />
        }
      >
        <Row
          label="Tool servers"
          note="They give builds more to work with, such as a database or an issue tracker. Builds in the project folder or a worktree get them, and ask before each use unless you chose full autopilot. Questions, page reading and builds in Nagi's copy never get them."
          also="mcp server tool model context protocol add connector integration"
        >
          <Button icon="plus" onClick={() => setEditing("new")}>
            Add
          </Button>
        </Row>
        <Show when={servers()?.length}>
          <ul class="tool-list">
            <For each={servers()}>
              {(server) => (
                <ServerRow
                  server={server}
                  project={chosen()}
                  onRemove={() => setRemoving(server)}
                />
              )}
            </For>
          </ul>
        </Show>
      </Show>

      <Group title="Already in your agents">
        <div data-setting="mcp server skill agent claude codex grok gemini own set-up installed">
          <div class="tool-asked">
            <p class="st-note">
              {problem() ??
                (asking() && !found().length
                  ? "Asking your agents…"
                  : found().length
                    ? "Builds in the project folder have these too. Nagi only looks. To change them, use the agent itself."
                    : "No agent is installed on this computer.")}
            </p>
            <Button disabled={asking()} onClick={() => void ask(true)}>
              {asking() ? "Checking…" : "Check again"}
            </Button>
          </div>
          <For each={found()}>{(one) => <Agent of={one} />}</For>
        </div>
      </Group>

      <ServerDialog project={project()} />
      <Dialog
        open={removing() !== null}
        title={`Remove ${removing()?.name}?`}
        onClose={() => setRemoving(null)}
        footer={
          <>
            <Button kind="quiet" onClick={() => setRemoving(null)}>
              Cancel
            </Button>
            <Button
              kind="danger"
              onClick={() => {
                const server = removing();
                setRemoving(null);
                if (server) void remove(server);
              }}
            >
              Remove
            </Button>
          </>
        }
      >
        <p>Builds in all projects lose it, and Nagi forgets its keys.</p>
      </Dialog>
    </div>
  );
}
