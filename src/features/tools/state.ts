/** The tool servers for builds, and what the installed agents already have. */
import { createSignal } from "solid-js";
import type { FoundTools, ToolPlan, ToolServer } from "../../lib/commands/tools";
import type { AgentProvider } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { showToast } from "../../ui";

const [servers, setServers] = createSignal<ToolServer[] | null>(null);
/** The one being written, or "new". */
const [editing, setEditing] = createSignal<ToolServer | "new" | null>(null);

export type Tested = { state: "testing" } | { state: "works"; tools: string[] } | Failed;
type Failed = { state: "failed"; why: string };
const [tested, setTested] = createSignal<Record<string, Tested | undefined>>({});

export { editing, servers, setEditing, tested };

export const said = (e: unknown) =>
  e instanceof AppError ? e.message : "That didn't work. Try again.";
const problem = (e: unknown) => showToast(said(e), { error: true });

export async function loadServers(): Promise<void> {
  setServers(await call("tools_list"));
}
const put = (server: ToolServer) =>
  setServers((now) =>
    [...(now ?? []).filter((s) => s.id !== server.id), server].sort((a, b) =>
      a.name.localeCompare(b.name, "en", { sensitivity: "base" }),
    ),
  );

export const usedIn = (server: ToolServer, project: string | null): boolean =>
  (project ? server.projects[project] : undefined) ?? server.everywhere;

export async function use(server: ToolServer, project: string | null, on: boolean): Promise<void> {
  try {
    put(await call("tools_use", { id: server.id, workspaceId: project, on }));
  } catch (e) {
    problem(e);
    await loadServers().catch(() => {});
  }
}

export async function test(id: string, project: string | null): Promise<void> {
  const tell = (how: Tested) => setTested((now) => ({ ...now, [id]: how }));
  tell({ state: "testing" });
  try {
    tell({ state: "works", tools: await call("tools_test", { id, workspaceId: project }) });
  } catch (e) {
    tell({ state: "failed", why: said(e) });
  }
}

/** Keeps it, and looks at once whether it works. */
export async function save(plan: ToolPlan, project: string | null): Promise<void> {
  const server = await call("tools_save", { plan });
  put(server);
  void test(server.id, project);
}
export async function remove(server: ToolServer): Promise<void> {
  try {
    await call("tools_remove", { id: server.id });
    setServers((now) => now?.filter((s) => s.id !== server.id) ?? now);
  } catch (e) {
    problem(e);
  }
}

/* What the agents have ------------------------------------------------------ */

type Id = AgentProvider["id"];
const [known, setKnown] = createSignal<Record<string, FoundTools | undefined>>({});
const key = (provider: Id, project: string | null) => `${provider} ${project ?? ""}`;
const asking = new Set<string>();

/** What is known of one agent in a project so far. */
export const toolsOf = (provider: Id | undefined, project: string | null) =>
  provider && known()[key(provider, project)];

/** Finds out about one agent, unless it is known or being asked. */
export async function lookFor(provider: Id, project: string | null): Promise<void> {
  const at = key(provider, project);
  const fresh = known()[at];
  if (asking.has(at) || (fresh && Date.now() - fresh.readAt < 5 * 60_000)) return;
  asking.add(at);
  try {
    await look(project, provider, false);
  } catch {
    // The box then offers what it has itself.
  } finally {
    asking.delete(at);
  }
}
/** Asks one agent, or all that are installed. */
export async function look(
  project: string | null,
  provider: Id | null,
  again: boolean,
): Promise<FoundTools[]> {
  const found = await call("tools_found", { workspaceId: project, provider, again });
  const all = Object.fromEntries((found ?? []).map((f) => [key(f.provider, project), f]));
  setKnown((now) => ({ ...now, ...all }));
  return found ?? [];
}
