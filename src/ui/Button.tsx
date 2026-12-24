import { type JSX, Show, splitProps } from "solid-js";
import { Icon, type IconName } from "./Icon";

type Native = JSX.ButtonHTMLAttributes<HTMLButtonElement>;

/** The operating system draws `title` tooltips above native pages; HTML cannot. */
function tip(label: string, keys?: string) {
  return keys ? `${label} (${keys})` : label;
}

export function Button(
  props: Native & { kind?: "primary" | "plain" | "danger" | "quiet"; icon?: IconName },
) {
  const [own, rest] = splitProps(props, ["kind", "icon", "children", "class"]);
  return (
    <button
      type="button"
      {...rest}
      class={`ui-button ${own.class ?? ""}`}
      data-kind={own.kind ?? "plain"}
    >
      <Show when={own.icon}>{(name) => <Icon name={name()} />}</Show>
      {own.children}
    </button>
  );
}

/** An icon-only button. `label` is both the accessible name and the tooltip. */
export function IconButton(
  props: Omit<Native, "title" | "aria-label"> & {
    icon: IconName;
    label: string;
    keys?: string;
    filled?: boolean;
    pressed?: boolean;
    size?: number;
  },
) {
  const [own, rest] = splitProps(props, [
    "icon",
    "label",
    "keys",
    "filled",
    "pressed",
    "class",
    "size",
  ]);
  return (
    <button
      type="button"
      {...rest}
      class={`ui-icon-button ${own.class ?? ""}`}
      aria-label={own.label}
      aria-pressed={own.pressed}
      title={tip(own.label, own.keys)}
    >
      <Icon name={own.icon} filled={own.filled} size={own.size} />
    </button>
  );
}
