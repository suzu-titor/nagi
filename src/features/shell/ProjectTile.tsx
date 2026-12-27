import { Show } from "solid-js";
import type { Workspace } from "../../lib/contracts";
import { Icon, type IconName } from "../../ui";
import { lookOf } from "./rail";
import { GROUP_ICON_SET } from "./ThreadGroupDialog";

/** Cloth colours of the notebook covers, so a project looks at home among its things. */
const DYES = ["sand", "rose", "green", "violet", "amber", "slate", "teal"] as const;

/** The same project always gets the same colour, without having to remember one. */
const dyeOf = (id: string) => {
  let sum = 0;
  for (const c of id) sum = (sum * 31 + (c.codePointAt(0) ?? 0)) % 9973;
  return DYES[sum % DYES.length];
};

/** The first letters of two words, or the first two of a single one. */
export function lettersOf(name: string): string {
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  const [first = "", second] = words;
  const letters = second ? [...first].slice(0, 1).concat([...second][0] ?? "") : [...first];
  return letters.slice(0, 2).join("").toUpperCase();
}

export function ProjectTile(props: { project: Workspace; small?: boolean }) {
  const look = () => lookOf(props.project.id);
  const logo = () => look()?.logo;
  const iconSpec = () => look()?.icon ?? null;
  const iconName = () => {
    const spec = iconSpec();
    if (!spec?.startsWith("icon:")) return null;
    const raw = spec.slice(5);
    return GROUP_ICON_SET.has(raw) ? (raw as IconName) : null;
  };
  const emoji = () => {
    const spec = iconSpec();
    if (!spec) return null;
    return spec.startsWith("emoji:") ? spec.slice(6) : !spec.startsWith("icon:") ? spec : null;
  };
  return (
    <span
      class="bw-tile"
      data-small={props.small ? "" : undefined}
      style={{ "--dye": `var(--cover-${dyeOf(props.project.id)})` }}
      aria-hidden="true"
    >
      <Show
        when={logo()}
        fallback={
          <Show
            when={iconName()}
            fallback={
              <Show when={emoji()} fallback={lettersOf(props.project.name)}>
                {(ch) => <span class="bw-tile-emoji">{ch()}</span>}
              </Show>
            }
          >
            {(name) => <Icon name={name()} size={props.small ? 10 : 13} />}
          </Show>
        }
      >
        {(src) => <img src={src()} alt="" draggable={false} />}
      </Show>
    </span>
  );
}
