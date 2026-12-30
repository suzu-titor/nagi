import { createSignal } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { ProjectDefaults } from "../../lib/commands/threads";

type All = Readonly<Record<string, Partial<ProjectDefaults>>>;
const [all, setAll] = createSignal<All>({});

/** What each project's own settings say. The list of projects brings them. */
export { setAll as setProjectDefaults };

/** What builds in the open project start with, where it differs from the general settings. */
export const projectDefaults = (id = workspace()?.id ?? "") => all()[id];
