import type { Space, SpaceCommands, SpaceProject } from "../lib/commands/spaces";
import type { Tab, TabGroup, Workspace } from "../lib/contracts";

type Handlers = {
  [K in keyof SpaceCommands]: (args: SpaceCommands[K][0]) => SpaceCommands[K][1];
};

const mode = (
  id: string,
  name: string,
  icon: string,
  tint: string,
  homeId: string | null,
): Space => ({
  ...{ id, name, icon, tint, homeId, lastId: null, archivedAt: null, removedAt: null },
  projects: [],
});

/** Every project gets a look, so that pictures show what a person would make of them. */
const LOOKS: [string, string][] = [
  ["calm", "moss"],
  ["star", "lamp"],
  ["sound", "clay"],
  ["book", "dusk"],
  ["globe", "mist"],
  ["tool", "slate"],
  ["heart", "clay"],
  ["build", "moss"],
];

/** The modes Nagi begins with and one that was made, with the made-up projects among them. */
export function spaceHandlers(of: {
  browsing: Workspace;
  projects: () => Workspace[];
  add: (home: Workspace) => void;
  tabs: () => Tab[];
  groups: () => TabGroup[];
  /** Puts all of them in Work, for a full sidebar. */
  together: boolean;
}): Handlers {
  let spaces: Space[] = [
    mode("internet", "Internet", "globe", "mist", of.browsing.id),
    mode("study", "Study", "book", "lamp", null),
    mode("work", "Work", "briefcase", "dusk", null),
    mode("band", "Band practice", "sound", "clay", null),
  ];
  const find = (id: string) => {
    const found = spaces.find((s) => s.id === id);
    if (!found) throw { code: "not_found", message: "That mode no longer exists." };
    return found;
  };
  const project = (id: string): SpaceProject | undefined =>
    spaces.flatMap((s) => s.projects).find((p) => p.id === id);
  const put = (id: string, projectId: string) => {
    const [icon, tint] = LOOKS[of.projects().findIndex((p) => p.id === projectId)] ?? [];
    const now = project(projectId) ?? {
      ...{ id: projectId, icon: icon ?? "folder", tint: tint ?? "slate" },
      ...{ folded: true, archivedAt: null },
    };
    for (const s of spaces) s.projects = s.projects.filter((p) => p.id !== projectId);
    find(id).projects.push(now);
  };
  of.projects().forEach((p, i) => {
    if (p.path) put(of.together ? "work" : i === 2 ? "band" : i === 3 ? "study" : "work", p.id);
  });
  const sort = <T extends { id: string }>(all: T[], ids: string[]) => {
    const moved = ids.flatMap((id) => all.find((x) => x.id === id) ?? []);
    return all.map((x) => (ids.includes(x.id) ? (moved.shift() ?? x) : x));
  };
  const place = (workspaceId: string) => ({
    workspaceId,
    tabs: of.tabs().filter((t) => t.workspaceId === workspaceId),
    groups: of.groups().filter((g) => g.workspaceId === workspaceId),
  });
  const change = (id: string, to: Partial<Space>) => {
    Object.assign(find(id), to);
    return null;
  };
  return {
    space_list: () => {
      for (const p of of.projects()) if (p.path && !project(p.id)) put("work", p.id);
      return spaces.map((s) => ({ ...s, projects: s.projects.map((p) => ({ ...p })) }));
    },
    space_open: ({ id }) => {
      const found = find(id);
      if (id === "internet") return of.browsing;
      const known = of.projects().find((p) => p.id === found.homeId);
      if (known) return known;
      const home: Workspace = {
        ...{ id: `home-${id}`, name: found.name, path: null, trusted: false },
        ...{ createdAt: Date.now(), lastOpenedAt: 0 },
      };
      found.homeId = home.id;
      of.add(home);
      return home;
    },
    space_save: ({ id, name, icon, tint }) => {
      if (!name.trim()) throw { code: "invalid", message: "Give the mode a name." };
      if (id) change(id, { name, icon, tint });
      const made = id ?? crypto.randomUUID();
      if (!id) spaces = [...spaces, mode(made, name, icon, tint, null)];
      return made;
    },
    space_order: ({ ids }) => {
      spaces = sort(spaces, ids);
      return null;
    },
    space_put: ({ id, projectId }) => {
      put(id, projectId);
      return null;
    },
    space_archive: ({ id }) => change(id, { archivedAt: Date.now() }),
    space_remove: ({ id }) => change(id, { removedAt: Date.now() }),
    space_restore: ({ id }) => change(id, { archivedAt: null, removedAt: null }),
    space_erase: ({ id }) => {
      spaces = spaces.filter((s) => s.id !== id);
      return null;
    },
    space_project_save: ({ id, name, icon, tint }) => {
      Object.assign(project(id) ?? {}, { icon, tint });
      Object.assign(of.projects().find((p) => p.id === id) ?? {}, { name });
      return null;
    },
    space_project_fold: ({ id, folded }) => {
      Object.assign(project(id) ?? {}, { folded });
      return null;
    },
    space_project_order: ({ ids }) => {
      for (const s of spaces) s.projects = sort(s.projects, ids);
      return null;
    },
    space_project_archive: ({ id, archived }) => {
      Object.assign(project(id) ?? {}, { archivedAt: archived ? Date.now() : null });
      return null;
    },
    tab_places: ({ workspaceIds }) => workspaceIds.map(place),
    tab_move: ({ ids, workspaceId }) => {
      const last = Math.max(-1, ...place(workspaceId).tabs.map((t) => t.position));
      ids.forEach((id, i) => {
        const tab = of.tabs().find((t) => t.id === id);
        const to = { workspaceId, position: last + 1 + i, groupId: null, pinned: false };
        if (tab) Object.assign(tab, to);
      });
      return null;
    },
    tab_group_move: ({ id, workspaceId }) => {
      const group = of.groups().find((g) => g.id === id);
      if (group) group.workspaceId = workspaceId;
      for (const t of of.tabs()) if (t.groupId === id) t.workspaceId = workspaceId;
      return null;
    },
  };
}
