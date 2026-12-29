import { createSignal, createUniqueId, For, Show } from "solid-js";
import { setWorkspaces, workspace } from "../../lib/app-state";
import type { Space } from "../../lib/commands/spaces";
import { AppError, call } from "../../lib/ipc";
import { Button, Dialog, Icon, showToast } from "../../ui";
import { attempt } from "../shell/data";
import {
  editing,
  iconOf,
  loadSpaces,
  projectsOf,
  removing,
  SPACE_ICONS,
  setEditing,
  setRemoving,
  spaces,
  TINTS,
} from "./state";
import "./spaces.css";

const reload = async () => {
  const [all] = await Promise.all([call("workspace_list"), loadSpaces()]);
  setWorkspaces(all);
};

function Edit(props: { space: Space | null }) {
  const id = createUniqueId();
  /** The first look that no space has yet, so that a new one is told apart at once. */
  const unused = <T extends { id: string }>(all: readonly T[], used: (s: Space) => string) =>
    (all.find((x) => !spaces().some((s) => used(s) === x.id)) ?? all[0])?.id ?? "";
  const [name, setName] = createSignal(props.space?.name ?? "");
  const [icon, setIcon] = createSignal<string>(
    props.space ? iconOf(props.space) : unused(SPACE_ICONS, (s) => s.icon),
  );
  const [tint, setTint] = createSignal(props.space?.tint ?? unused(TINTS, (s) => s.tint));
  const [problem, setProblem] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const close = () => setEditing(null);
  const save = async (e: SubmitEvent) => {
    e.preventDefault();
    if (busy()) return;
    setBusy(true);
    try {
      await call("space_save", {
        ...{ id: props.space?.id ?? null, name: name(), icon: icon(), tint: tint() },
      });
      await reload();
      close();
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
    <Dialog open title={props.space ? "Name and look" : "New space"} onClose={close}>
      <form class="sh-form" onSubmit={save} novalidate>
        <Show when={!props.space}>
          <p class="sp-about">
            It keeps its own tabs, notes and conversations, and you can put projects in it.
          </p>
        </Show>
        <label for={`${id}-name`}>Name</label>
        <input
          id={`${id}-name`}
          type="text"
          autofocus
          autocomplete="off"
          maxLength={40}
          placeholder="Side projects"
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
          <Button kind="quiet" onClick={close}>
            Cancel
          </Button>
          <Button kind="primary" type="submit" disabled={busy()}>
            {props.space ? "Save" : "Make space"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Remove(props: { space: Space; onLeave: () => Promise<void> }) {
  const [busy, setBusy] = createSignal(false);
  const close = () => setRemoving(null);
  const count = () => projectsOf(props.space).length;
  const remove = async () => {
    setBusy(true);
    const { space } = props;
    await attempt(`Couldn't remove ${space.name}`, async () => {
      if (workspace()?.id === space.homeId) await props.onLeave();
      await call("space_remove", { id: space.id });
      await reload();
      showToast(`Removed ${space.name}`);
    });
    close();
  };
  const work = () => spaces().find((s) => s.id === "work")?.name ?? "Work";
  return (
    <Dialog
      open
      title={`Remove ${props.space.name}?`}
      onClose={close}
      footer={
        <>
          <Button kind="quiet" autofocus onClick={close}>
            Cancel
          </Button>
          <Button kind="danger" disabled={busy()} onClick={() => void remove()}>
            Remove space
          </Button>
        </>
      }
    >
      <p>
        <Show when={props.space.homeId} fallback="Nothing was kept in it. ">
          Its own tabs, notes and conversations are deleted.{" "}
        </Show>
        <Show when={count() > 0}>
          {count() === 1 ? "Its project moves" : `Its ${count()} projects move`} to {work()}, with
          everything in {count() === 1 ? "it" : "them"}.
        </Show>
      </p>
    </Dialog>
  );
}

/** Mounted once, for the start screen and for an open project alike. */
export function SpaceDialogs(props: { onLeave: () => Promise<void> }) {
  return (
    <>
      <Show when={editing()} keyed>
        {(space) => <Edit space={space === "new" ? null : space} />}
      </Show>
      <Show when={removing()} keyed>
        {(space) => <Remove space={space} onLeave={props.onLeave} />}
      </Show>
    </>
  );
}
