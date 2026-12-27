import { createMemo, createSignal, For, Show } from "solid-js";
import type { TalkFilter, Workspace } from "../../lib/contracts";
import { Icon, Popover } from "../../ui";
import { ProjectTile } from "./ProjectTile";
import {
  chooseFilter,
  projectScope,
  railFilter,
  railGrouped,
  setProjectScope,
  setRailGrouped,
  toggleProjectScope,
} from "./rail";
import { FILTERS, filterName } from "./threads";

/**
 * Filter trigger & popover beside Build's search field:
 * - Search and filter by one or several projects (Shift+click toggles multi-project)
 * - Add project button and per-project settings gear
 * - Flat list vs Group by project switch
 * - Mode and state filters (matching Nagi's TalkFilter)
 */
export function RailFilterMenu(props: {
  projects: Workspace[];
  onAddProject: () => void;
  onProjectSettings: (project: Workspace) => void;
}) {
  let anchor!: HTMLButtonElement;
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal("");

  const scopedList = createMemo(() => {
    const scope = projectScope();
    if (scope.size === 0) return [];
    return props.projects.filter((p) => scope.has(p.id));
  });

  const filteredProjects = createMemo(() => {
    const q = query().trim().toLowerCase();
    if (!q) return props.projects;
    return props.projects.filter((p) => p.name.toLowerCase().includes(q));
  });

  const hasNonDefaultFilter = () => railFilter() !== "mode" || projectScope().size > 0;

  const triggerLabel = () => {
    const parts: string[] = [];
    if (scopedList().length > 0) {
      parts.push(
        `Projects: ${scopedList()
          .map((p) => p.name)
          .join(", ")}`,
      );
    } else {
      parts.push("Projects and filters");
    }
    if (railFilter() !== "mode") {
      parts.push(`Show: ${filterName(railFilter())}`);
    }
    return parts.join(" · ");
  };

  const selectProject = (project: Workspace, shift: boolean) => {
    if (shift) {
      toggleProjectScope(project.id);
      return;
    }
    const scope = projectScope();
    if (scope.size === 1 && scope.has(project.id)) {
      setProjectScope([]);
    } else {
      setProjectScope([project.id]);
    }
    setOpen(false);
  };

  const pickFilter = (value: TalkFilter) => {
    chooseFilter(value);
  };

  return (
    <>
      <button
        ref={anchor}
        type="button"
        class="rl-icon-btn rl-filter-btn"
        aria-haspopup="dialog"
        aria-expanded={open()}
        aria-label={triggerLabel()}
        title={triggerLabel()}
        data-active={hasNonDefaultFilter() ? "" : undefined}
        onClick={() => {
          setQuery("");
          setOpen((v) => !v);
        }}
      >
        <Show when={scopedList().length > 0} fallback={<Icon name="filter" size={15} />}>
          <span class="rl-filter-tiles">
            <For each={scopedList().slice(0, 2)}>
              {(project) => <ProjectTile project={project} small />}
            </For>
          </span>
        </Show>
        <Show when={railFilter() !== "mode"}>
          <span class="rl-filter-dot" aria-hidden="true" />
        </Show>
      </button>

      <Show when={open()}>
        <Popover
          anchor={anchor}
          align="start"
          label="Filter projects and conversations"
          onClose={() => setOpen(false)}
        >
          <div class="rl-filter-pop">
            <div class="rl-filter-search">
              <Icon name="search" size={13} />
              <input
                type="text"
                aria-label="Search projects"
                placeholder="Search projects…"
                value={query()}
                onInput={(e) => setQuery(e.currentTarget.value)}
              />
            </div>

            <fieldset class="rl-filter-section" aria-label="Projects">
              <button
                type="button"
                class="rl-pop-row"
                onClick={() => {
                  setOpen(false);
                  props.onAddProject();
                }}
              >
                <Icon name="folderPlus" size={14} />
                <span class="rl-pop-label">Add project…</span>
              </button>

              <button
                type="button"
                class="rl-pop-row"
                aria-pressed={projectScope().size === 0}
                data-checked={projectScope().size === 0 ? "" : undefined}
                onClick={() => {
                  setProjectScope([]);
                  setOpen(false);
                }}
              >
                <Icon name="folder" size={14} />
                <span class="rl-pop-label">All projects</span>
                <Show when={projectScope().size === 0}>
                  <Icon name="check" size={13} />
                </Show>
              </button>

              <div class="rl-filter-projects">
                <For
                  each={filteredProjects()}
                  fallback={<p class="rl-pop-empty">No matching projects.</p>}
                >
                  {(project) => {
                    const checked = () => projectScope().has(project.id);
                    return (
                      <div class="rl-pop-proj-wrap">
                        <button
                          type="button"
                          class="rl-pop-row rl-pop-proj"
                          aria-pressed={checked()}
                          data-checked={checked() ? "" : undefined}
                          title="Click to filter, Shift+click to select several"
                          onClick={(e) => selectProject(project, e.shiftKey)}
                        >
                          <ProjectTile project={project} small />
                          <span class="rl-pop-label" dir="auto">
                            {project.name}
                          </span>
                          <Show when={checked()}>
                            <Icon name="check" size={13} />
                          </Show>
                        </button>
                        <button
                          type="button"
                          class="rl-pop-gear"
                          aria-label={`Settings for ${project.name}`}
                          title="Project settings"
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpen(false);
                            props.onProjectSettings(project);
                          }}
                        >
                          <Icon name="settings" size={13} />
                        </button>
                      </div>
                    );
                  }}
                </For>
              </div>
            </fieldset>

            <div class="rl-pop-sep" />

            <fieldset class="rl-filter-section" aria-label="View">
              <button
                type="button"
                class="rl-pop-row"
                aria-pressed={railGrouped()}
                data-checked={railGrouped() ? "" : undefined}
                onClick={() => setRailGrouped(!railGrouped())}
              >
                <Icon name="layers" size={14} />
                <span class="rl-pop-label">Group by project</span>
                <Show when={railGrouped()}>
                  <Icon name="check" size={13} />
                </Show>
              </button>
            </fieldset>

            <div class="rl-pop-sep" />

            <fieldset class="rl-filter-section" aria-label="Show">
              <For each={FILTERS}>
                {(group) => (
                  <div class="rl-filter-group">
                    <span class="rl-pop-heading">{group.heading}</span>
                    <div class="rl-filter-chips">
                      <For each={group.options}>
                        {(opt) => (
                          <button
                            type="button"
                            class="rl-chip"
                            aria-pressed={railFilter() === opt.value}
                            data-active={railFilter() === opt.value ? "" : undefined}
                            onClick={() => pickFilter(opt.value)}
                          >
                            {opt.label}
                          </button>
                        )}
                      </For>
                    </div>
                  </div>
                )}
              </For>
            </fieldset>
          </div>
        </Popover>
      </Show>
    </>
  );
}
