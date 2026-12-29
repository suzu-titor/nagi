import { createSignal, createUniqueId, For, type JSX, Show } from "solid-js";
import { AppError } from "../../lib/ipc";
import { Button, Dialog, Icon } from "../../ui";
import { iconOf, SPACE_ICONS, TINTS } from "./state";

export interface Look {
  name: string;
  icon: string;
  tint: string;
}

/** The name, icon and colour of a mode or a project, in one dialog. */
export function LookForm(props: {
  title: string;
  begin: Look;
  example: string;
  done: string;
  save: (look: Look) => Promise<unknown>;
  onClose: () => void;
  children?: JSX.Element;
}) {
  const id = createUniqueId();
  const [name, setName] = createSignal(props.begin.name);
  const [icon, setIcon] = createSignal(props.begin.icon);
  const [tint, setTint] = createSignal(props.begin.tint);
  const [problem, setProblem] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const save = async (e: SubmitEvent) => {
    e.preventDefault();
    if (busy()) return;
    setBusy(true);
    try {
      await props.save({ name: name(), icon: icon(), tint: tint() });
      props.onClose();
    } catch (cause) {
      setProblem(cause instanceof AppError ? cause.message : "That did not work. Try again.");
      setBusy(false);
      document.getElementById(`${id}-name`)?.focus();
    }
  };
  const Picks = (p: {
    title: string;
    of: readonly { id: string; label: string }[];
    chosen: string;
    choose: (id: string) => void;
    colours?: boolean;
  }) => (
    <fieldset class="sp-picks" data-colours={p.colours ? "" : undefined}>
      <legend>{p.title}</legend>
      <For each={p.of}>
        {(one) => (
          <label title={one.label} data-tint={p.colours ? one.id : undefined}>
            <input
              type="radio"
              name={`${id}-${p.title}`}
              aria-label={one.label}
              checked={p.chosen === one.id}
              onChange={() => p.choose(one.id)}
            />
            <Show when={!p.colours}>
              <Icon name={iconOf({ icon: one.id })} />
            </Show>
          </label>
        )}
      </For>
    </fieldset>
  );
  return (
    <Dialog open title={props.title} onClose={props.onClose}>
      <form class="sh-form" onSubmit={save} novalidate>
        {props.children}
        <label for={`${id}-name`}>Name</label>
        <input
          id={`${id}-name`}
          type="text"
          autofocus
          autocomplete="off"
          maxLength={40}
          placeholder={props.example}
          value={name()}
          aria-invalid={!!problem()}
          aria-describedby={problem() ? `${id}-problem` : undefined}
          onInput={(e) => {
            setName(e.currentTarget.value);
            setProblem("");
          }}
        />
        <Show when={problem()}>
          <p id={`${id}-problem`} class="sh-problem" role="alert">
            {problem()}
          </p>
        </Show>
        <Picks title="Icon" of={SPACE_ICONS} chosen={icon()} choose={setIcon} />
        <Picks title="Colour" of={TINTS} chosen={tint()} choose={setTint} colours />
        <div class="sh-form-buttons">
          <Button kind="quiet" onClick={props.onClose}>
            Cancel
          </Button>
          <Button kind="primary" type="submit" disabled={busy()}>
            {props.done}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
