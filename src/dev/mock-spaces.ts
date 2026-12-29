import type { Space, SpaceCommands } from "../lib/commands/spaces";
import type { Workspace } from "../lib/contracts";

type Handlers = {
  [K in keyof SpaceCommands]: (args: SpaceCommands[K][0]) => SpaceCommands[K][1];
};

const space = (id: string, name: string, icon: string, tint: string, homeId: string | null) => ({
  ...{ id, name, icon, tint, homeId, projectIds: [] as string[] },
});

/** The spaces Nagi begins with and one that was made, with the made-up projects among them. */
export function spaceHandlers(
  browsing: Workspace,
  projects: () => Workspace[],
  add: (home: Workspace) => void,
): Handlers {
  let spaces: Space[] = [
    space("internet", "Internet", "globe", "mist", browsing.id),
    space("study", "Study", "book", "lamp", null),
    space("work", "Work", "briefcase", "dusk", null),
    space("band", "Band practice", "sound", "clay", null),
  ];
  const put = (id: string, projectId: string) => {
    spaces = spaces.map((s) => ({
      ...s,
      projectIds: [
        ...s.projectIds.filter((p) => p !== projectId),
        ...(s.id === id ? [projectId] : []),
      ],
    }));
  };
  const [, , recorder, weights] = projects();
  if (recorder) put("band", recorder.id);
  if (weights) put("study", weights.id);
  return {
    space_list: () => spaces,
    space_open: ({ id }) => {
      const found = spaces.find((s) => s.id === id);
      if (!found) throw { code: "not_found", message: "That space no longer exists." };
      if (id === "internet") return browsing;
      const known = projects().find((p) => p.id === found.homeId);
      if (known) return known;
      const now = Date.now();
      const home = {
        ...{ id: `home-${id}`, name: found.name, path: null, trusted: false },
        ...{ createdAt: now, lastOpenedAt: now },
      };
      found.homeId = home.id;
      add(home);
      return home;
    },
    space_save: ({ id, name, icon, tint }) => {
      const known = spaces.find((s) => s.id === id);
      if (!name.trim()) throw { code: "invalid", message: "Give the space a name." };
      if (known) Object.assign(known, { name, icon, tint });
      const made = id ?? crypto.randomUUID();
      if (!known) spaces = [...spaces, space(made, name, icon, tint, null)];
      return made;
    },
    space_put: ({ id, projectId }) => {
      put(id, projectId);
      return null;
    },
    space_remove: ({ id }) => {
      spaces = spaces.filter((s) => s.id !== id);
      return null;
    },
  };
}
