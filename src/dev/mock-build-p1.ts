/**
 * Mock extensions for Build's thread list (P1): snooze, wake, manual ordering,
 * per-thread auto-settle, project creation/cloning, project defaults, and rich
 * row states (PR badge, worktree path, working duration, woke, snoozed, draft).
 */
import { emit } from "@tauri-apps/api/event";
import type {
  GithubRepo,
  ProjectDefaults,
  ProjectLook,
  ThreadGroup,
} from "../lib/commands/threads";
import type { ThreadSummary, Workspace } from "../lib/contracts";
import { type Handlers, HOUR, id, now } from "./mock-tools";

interface ThreadMeta {
  snoozedUntil: number | null;
  wokeAt: number | null;
  sortOrder: number | null;
  autoSettle: boolean;
  workingStartedAt: number | null;
  draftText: string | null;
  groupId: string | null;
  worktreePath: string | null;
  pullRequest: ThreadSummary["pullRequest"];
  /** Override for renamed/retitled titles in mock. */
  title?: string;
}

export function buildP1Handlers(
  base: Handlers,
  projects: {
    list: () => Workspace[];
    add: (w: Workspace) => void;
  },
): Handlers {
  const meta = new Map<string, ThreadMeta>();
  const projectDefaults = new Map<string, ProjectDefaults>();
  const projectIcons = new Map<string, string | null>();
  let groups: ThreadGroup[] = [];
  const seeded = new Set<string>();
  const extraLooks: ProjectLook[] = [];

  const ensure = (t: ThreadSummary): ThreadMeta => {
    let m = meta.get(t.id);
    if (!m) {
      m = {
        snoozedUntil: null,
        wokeAt: null,
        sortOrder: null,
        autoSettle: true,
        workingStartedAt:
          t.state === "running" || t.state === "queued" || t.state === "waiting"
            ? Date.now() - 18_000
            : null,
        draftText: null,
        groupId: null,
        worktreePath: null,
        pullRequest: null,
      };
      meta.set(t.id, m);
    }
    return m;
  };

  /** Seeds believable P1 states once on the existing mock threads. */
  const enrich = (threads: ThreadSummary[]): ThreadSummary[] => {
    const nowMs = Date.now();
    for (const t of threads) {
      const m = ensure(t);
      if (!seeded.has(t.id)) {
        seeded.add(t.id);
        if (t.title === "How predictions work") {
          m.worktreePath = "C:\\Projects\\tide-tables\\.worktrees\\midnight-bound";
          m.pullRequest = {
            number: 42,
            state: "open",
            url: "https://github.com/example/tide-tables/pull/42",
          };
        } else if (t.title === "Fade the lamps in at dusk") {
          m.workingStartedAt = nowMs - 14_000;
        } else if (t.title === "Rename takes by location") {
          m.snoozedUntil = nowMs + 3 * HOUR;
        } else if (t.title === "Battery estimate") {
          m.wokeAt = nowMs - 60_000;
        } else if (t.title === "Gapless files over 4 GB") {
          m.pullRequest = {
            number: 17,
            state: "merged",
            url: "https://github.com/example/field-recorder/pull/17",
          };
          m.draftText = "Check whether 64-bit WAV headers also need RF64 chunks";
        }
      }
      // Wake any snoozed thread whose deadline passed.
      if (m.snoozedUntil !== null && m.snoozedUntil > 0 && m.snoozedUntil <= nowMs) {
        m.wokeAt = m.snoozedUntil;
        m.snoozedUntil = null;
      }
    }
    return threads.map((t) => {
      const m = ensure(t);
      return {
        ...t,
        title: m.title ?? t.title,
        snoozedUntil: m.snoozedUntil,
        wokeAt: m.wokeAt,
        sortOrder: m.sortOrder,
        autoSettle: m.autoSettle,
        workingStartedAt:
          t.state === "running" || t.state === "queued" || t.state === "waiting"
            ? (m.workingStartedAt ?? nowMs - 12_000)
            : null,
        draftText: m.draftText,
        groupId: m.groupId,
        worktreePath: m.worktreePath,
        pullRequest: m.pullRequest,
      };
    });
  };

  const baseRailLoad = base.rail_load;
  const baseThreadList = base.thread_list;
  const baseThreadMark = base.thread_mark;
  const baseSaveDraft = base.thread_save_draft;

  const notify = (threadId: string) =>
    void emit("thread:changed", {
      workspaceId: projects.list()[0]?.id ?? "",
      threadId,
    });

  return {
    rail_load: () => {
      const raw = baseRailLoad?.(undefined as never) as {
        projects: ProjectLook[];
        threads: ThreadSummary[];
      };
      const allLooks = [...raw.projects, ...extraLooks].map((look) => ({
        ...look,
        ...(projectDefaults.get(look.workspaceId) ?? {}),
        icon: projectIcons.has(look.workspaceId)
          ? (projectIcons.get(look.workspaceId) ?? null)
          : (look.icon ?? null),
      }));
      return {
        projects: allLooks,
        threads: enrich(raw.threads),
        groups: [...groups],
      };
    },
    thread_list: (args) => {
      const list = (baseThreadList?.(args) as ThreadSummary[] | undefined) ?? [];
      return enrich(list);
    },
    thread_mark: (args) => {
      const m = meta.get(args.threadId);
      if (m) {
        if (args.mark === "seen") m.wokeAt = null;
        if (args.mark === "settle" || args.mark === "archive" || args.mark === "restore") {
          m.snoozedUntil = null;
          m.wokeAt = null;
        }
        if (args.mark === "pin") m.snoozedUntil = null;
      }
      return baseThreadMark?.(args) ?? null;
    },
    thread_save_draft: (args) => {
      const m = meta.get(args.threadId);
      const firstLine =
        args.draft.text
          .split("\n")
          .map((s) => s.trim())
          .find(Boolean) ?? null;
      if (m) m.draftText = firstLine;
      else if (firstLine) {
        meta.set(args.threadId, {
          snoozedUntil: null,
          wokeAt: null,
          sortOrder: null,
          autoSettle: true,
          workingStartedAt: null,
          draftText: firstLine,
          groupId: null,
          worktreePath: null,
          pullRequest: null,
        });
      }
      return baseSaveDraft?.(args) ?? null;
    },
    thread_snooze: ({ threadId, until }) => {
      const m = meta.get(threadId) ?? {
        snoozedUntil: null,
        wokeAt: null,
        sortOrder: null,
        autoSettle: true,
        workingStartedAt: null,
        draftText: null,
        groupId: null,
        worktreePath: null,
        pullRequest: null,
      };
      m.snoozedUntil = until;
      m.wokeAt = null;
      meta.set(threadId, m);
      if (until !== null) {
        baseThreadMark?.({ threadId, mark: "restore" });
        baseThreadMark?.({ threadId, mark: "unpin" });
      }
      notify(threadId);
      return null;
    },
    thread_reorder: ({ threadIds, pin }) => {
      if (pin) {
        baseThreadMark?.({ threadId: pin.threadId, mark: pin.pinned ? "pin" : "unpin" });
      }
      threadIds.forEach((tid, index) => {
        const m = meta.get(tid);
        if (m) m.sortOrder = index * 100;
        else {
          meta.set(tid, {
            snoozedUntil: null,
            wokeAt: null,
            sortOrder: index * 100,
            autoSettle: true,
            workingStartedAt: null,
            draftText: null,
            groupId: null,
            worktreePath: null,
            pullRequest: null,
          });
        }
      });
      if (threadIds[0]) notify(threadIds[0]);
      return null;
    },
    thread_set_auto_settle: ({ threadId, enabled }) => {
      const m = meta.get(threadId);
      if (m) m.autoSettle = enabled;
      notify(threadId);
      return null;
    },
    thread_retitle: ({ threadId }) => {
      const raw = baseRailLoad?.(undefined as never) as { threads: ThreadSummary[] };
      const found = raw.threads.find((t) => t.id === threadId);
      if (!found) throw { code: "not_found", message: "That conversation no longer exists." };
      const next = `${found.title} (refined)`;
      const m = ensure(found);
      m.title = next;
      notify(threadId);
      return { ...found, title: next };
    },
    project_set_icon: ({ workspaceId, icon }) => {
      projectIcons.set(workspaceId, icon);
      return null;
    },
    project_set_settings: ({ workspaceId, defaults }) => {
      projectDefaults.set(workspaceId, defaults);
      return null;
    },
    github_repos: ({ query }) => {
      const sample: GithubRepo[] = [
        {
          nameWithOwner: "harbour/tide-tables",
          url: "https://github.com/harbour/tide-tables.git",
          description: "Coastal tide predictions and charts",
          isPrivate: false,
        },
        {
          nameWithOwner: "harbour/lantern-fw",
          url: "https://github.com/harbour/lantern-fw.git",
          description: "Dimmer firmware for harbour beacons",
          isPrivate: true,
        },
      ];
      const q = (query ?? "").trim().toLowerCase();
      return q ? sample.filter((r) => r.nameWithOwner.toLowerCase().includes(q)) : sample;
    },
    thread_group_create: ({ name, icon }) => {
      const g: ThreadGroup = {
        id: id("group"),
        name: name.trim(),
        icon: icon || "folder",
        collapsed: false,
        sortOrder: groups.length * 100,
      };
      groups = [...groups, g];
      return g;
    },
    thread_group_update: ({ groupId, name, icon, collapsed }) => {
      let updated: ThreadGroup | null = null;
      groups = groups.map((g) => {
        if (g.id !== groupId) return g;
        updated = {
          ...g,
          name: name ?? g.name,
          icon: icon ?? g.icon,
          collapsed: collapsed ?? g.collapsed,
        };
        return updated;
      });
      if (!updated) throw { code: "not_found", message: "That group no longer exists." };
      return updated;
    },
    thread_group_delete: ({ groupId }) => {
      groups = groups.filter((g) => g.id !== groupId);
      for (const m of meta.values()) {
        if (m.groupId === groupId) m.groupId = null;
      }
      return null;
    },
    thread_set_group: ({ threadId, groupId }) => {
      const m = meta.get(threadId);
      if (m) m.groupId = groupId;
      notify(threadId);
      return null;
    },
    project_create: ({ parentPath, name }) => {
      const clean = name.trim();
      if (!clean) throw { code: "invalid", message: "Enter a project name." };
      const created: Workspace = {
        id: id("project"),
        name: clean,
        path: `${parentPath.replace(/[\\/]+$/, "")}\\${clean}`,
        trusted: false,
        createdAt: now,
        lastOpenedAt: Date.now(),
      };
      projects.add(created);
      extraLooks.push({ workspaceId: created.id, branch: "main", logo: null, folded: false });
      return created;
    },
    project_new: ({ name }) => {
      const created: Workspace = {
        ...{ id: id("project"), name, path: `C:\\Users\\you\\Nagi\\${name}`, trusted: true },
        ...{ createdAt: now, lastOpenedAt: Date.now() },
      };
      projects.add(created);
      extraLooks.push({ workspaceId: created.id, branch: "main", logo: null, folded: false });
      return created;
    },
    project_clone: (async ({
      url,
      parentPath,
      name,
    }: {
      url: string;
      parentPath: string;
      name?: string | null;
    }) => {
      const trimmed = url.trim();
      if (!/^(https:\/\/|ssh:\/\/|[\w.-]+@[\w.-]+:)/.test(trimmed)) {
        throw { code: "invalid", message: "Only HTTPS and SSH Git addresses are allowed." };
      }
      await new Promise((r) => setTimeout(r, 900));
      const derived =
        name?.trim() ||
        trimmed
          .replace(/\/+$/, "")
          .split(/[/:]/)
          .pop()
          ?.replace(/\.git$/, "") ||
        "cloned-project";
      const cloned: Workspace = {
        id: id("project"),
        name: derived,
        path: `${parentPath.replace(/[\\/]+$/, "")}\\${derived}`,
        trusted: false,
        createdAt: now,
        lastOpenedAt: Date.now(),
      };
      projects.add(cloned);
      extraLooks.push({ workspaceId: cloned.id, branch: "main", logo: null, folded: false });
      return cloned;
    }) as unknown as Handlers["project_clone"],
  };
}
