import { createSignal, createUniqueId, Match, Show, Switch } from "solid-js";
import type { Space } from "../../lib/commands/spaces";
import type { Workspace } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { Button, Dialog, showToast } from "../../ui";
import { attempt, makeProject, pickFolder } from "../shell/data";
import { Arrange } from "./Arrange";
import { type Look, LookForm } from "./LookForm";
import type { Opens } from "./manage";
import {
  allSpaces,
  arranging,
  editing,
  erasing,
  homeOf,
  iconOf,
  lookOf,
  reload,
  SPACE_ICONS,
  setEditing,
  setErasing,
  spaces,
  TINTS,
} from "./state";
import "./spaces.css";

const close = () => setEditing(null);

function EditMode(props: { space: Space | null; actions: Opens }) {
  /** The first look that no mode has yet, so that a new one is told apart at once. */
  const unused = <T extends { id: string }>(all: readonly T[], used: (s: Space) => string) =>
    (all.find((x) => !spaces().some((s) => used(s) === x.id)) ?? all[0])?.id ?? "";
  const begin: Look = props.space
    ? { name: props.space.name, icon: iconOf(props.space), tint: props.space.tint }
    : { name: "", icon: unused(SPACE_ICONS, (s) => s.icon), tint: unused(TINTS, (s) => s.tint) };
  const save = async (look: Look) => {
    const id = await call("space_save", { id: props.space?.id ?? null, ...look });
    await reload();
    if (!props.space && id) {
      const created = spaces().find((s) => s.id === id);
      if (created) {
        await attempt(`Couldn't open ${created.name}`, async () => {
          await props.actions.openWorkspace(await homeOf(created));
        });
      }
    }
  };
  return (
    <LookForm
      title={props.space ? "Name and look" : "New mode"}
      begin={begin}
      example="Side projects"
      done={props.space ? "Save" : "Make mode"}
      save={save}
      onClose={close}
    >
      <Show when={!props.space}>
        <p class="sp-about">
          A mode has its own projects, tabs, notes and conversations. You stay signed in to the same
          sites in every mode: for separate accounts add another user, and for browsing that leaves
          nothing behind open an incognito window.
        </p>
      </Show>
    </LookForm>
  );
}

function NewProject(props: { space: Space | null; actions: Opens }) {
  const id = createUniqueId();
  const [name, setName] = createSignal("");
  const [problem, setProblem] = createSignal("");
  const [busy, setBusy] = createSignal(false);

  const create = async (e: SubmitEvent) => {
    e.preventDefault();
    if (busy()) return;
    const clean = name().trim();
    if (!clean) {
      setProblem("Give the project a name.");
      document.getElementById(`${id}-name`)?.focus();
      return;
    }
    setBusy(true);
    setProblem("");
    try {
      const made = await makeProject(clean, props.space ?? undefined);
      close();
      await attempt(`Couldn't open ${made.name}`, () => props.actions.openWorkspace(made));
    } catch (cause) {
      setProblem(cause instanceof AppError ? cause.message : "That did not work. Try again.");
      setBusy(false);
      document.getElementById(`${id}-name`)?.focus();
    }
  };

  const chooseFolder = async () => {
    if (busy()) return;
    setBusy(true);
    const picked = await pickFolder(props.space ?? undefined);
    if (!picked) {
      setBusy(false);
      return;
    }
    close();
    await attempt(`Couldn't open ${picked.name}`, () => props.actions.openWorkspace(picked));
  };

  return (
    <Dialog
      open
      title="New project"
      onClose={close}
      footer={
        <>
          <Button
            class="sp-start"
            icon="folder"
            kind="quiet"
            disabled={busy()}
            onClick={() => void chooseFolder()}
          >
            Choose a folder…
          </Button>
          <Button kind="quiet" disabled={busy()} onClick={close}>
            Cancel
          </Button>
          <Button kind="primary" type="submit" form={id} disabled={busy()}>
            {busy() ? "Creating…" : "Create project"}
          </Button>
        </>
      }
    >
      <form id={id} class="sh-form" onSubmit={(e) => void create(e)} novalidate>
        <p class="sp-about">Creates a folder in Nagi's projects folder, ready to use right away.</p>
        <label for={`${id}-name`}>Name</label>
        <input
          id={`${id}-name`}
          type="text"
          autofocus
          autocomplete="off"
          maxLength={60}
          placeholder="Tide tables"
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
      </form>
    </Dialog>
  );
}

function EditProject(props: { project: Workspace }) {
  const look = lookOf(props.project.id);
  const save = async (next: Look) => {
    await call("space_project_save", { id: props.project.id, ...next });
    await reload();
  };
  return (
    <LookForm
      title="Name and look"
      begin={{ name: props.project.name, icon: iconOf(look), tint: look.tint }}
      example="Tide tables"
      done="Save"
      save={save}
      onClose={close}
    />
  );
}

function Erase(props: { space: Space }) {
  const [busy, setBusy] = createSignal(false);
  const erase = async () => {
    setBusy(true);
    await attempt(`Couldn't delete ${props.space.name}`, async () => {
      await call("space_erase", { id: props.space.id });
      await reload();
      showToast(`Deleted ${props.space.name}`);
    });
    setErasing(null);
  };
  return (
    <Dialog
      open
      title={`Delete ${props.space.name} for good?`}
      onClose={() => setErasing(null)}
      footer={
        <>
          <Button kind="quiet" autofocus onClick={() => setErasing(null)}>
            Cancel
          </Button>
          <Button kind="danger" disabled={busy()} onClick={() => void erase()}>
            Delete mode
          </Button>
        </>
      }
    >
      <p>
        Its own tabs, notes and conversations are deleted and can't come back. Its projects stay
        with everything in them.
      </p>
    </Dialog>
  );
}

/** Mounted once, for the start screen and for an open project alike. */
export function SpaceDialogs(props: { actions: Opens }) {
  const project = () => {
    const now = editing();
    return now && now !== "new" && "project" in now ? now.project : null;
  };
  const newProject = () => {
    const now = editing();
    return now && now !== "new" && "newProject" in now ? { space: now.newProject } : null;
  };
  const mode = () => {
    const now = editing();
    return now && now !== "new" && "mode" in now
      ? (allSpaces().find((s) => s.id === now.mode.id) ?? now.mode)
      : null;
  };
  return (
    <>
      <Show when={arranging()}>
        <Arrange actions={props.actions} />
      </Show>
      <Switch>
        <Match when={editing() === "new"}>
          <EditMode space={null} actions={props.actions} />
        </Match>
        <Match when={newProject()} keyed>
          {(n) => <NewProject space={n.space} actions={props.actions} />}
        </Match>
        <Match when={project()} keyed>
          {(p) => <EditProject project={p} />}
        </Match>
        <Match when={editing() && mode()?.id} keyed>
          {(_) => <EditMode space={mode()} actions={props.actions} />}
        </Match>
      </Switch>
      <Show when={erasing()} keyed>
        {(space) => <Erase space={space} />}
      </Show>
    </>
  );
}
