import { createSignal, createUniqueId, For, Show } from "solid-js";
import { workspaces } from "../../lib/app-state";
import type { Workspace } from "../../lib/contracts";
import { AppError } from "../../lib/ipc";
import { Button, Dialog } from "../../ui";
import { conversation } from "../conversation/state";
import { homeOf, INTERNET, spaces } from "../spaces/state";
import { makeProject, pickFolder } from "./data";
import { type Move, moveTo, moving, setMoving, threadOf } from "./move";
import { rail } from "./rail";
import type { ShellActions } from "./types";
import { isBrowsing } from "./workspaces";
import "./page-actions.css";

interface Choice {
  id: string;
  name: string;
  detail: string;
  get: () => Workspace | Promise<Workspace>;
}

const NEW_PROJECT = "__new_project__";

const projects = (excludeId?: string | null): Choice[] =>
  workspaces()
    .filter((w) => !isBrowsing(w) && w.id !== excludeId)
    .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
    .map((w) => ({ id: w.id, name: w.name, detail: w.path ?? "", get: () => w }));

/** A mode keeps a conversation without a project as well. */
const homes = (excludeId?: string | null): Choice[] =>
  spaces()
    .filter((s) => s.id !== INTERNET && (s.homeId === null || s.homeId !== excludeId))
    .map((s) => ({ id: s.id, name: s.name, detail: "No project", get: () => homeOf(s) }));

function Choose(props: { move: Move; actions: ShellActions }) {
  const form = createUniqueId();
  let newNameInput: HTMLInputElement | undefined;
  const fromProjectId = () => {
    const id = threadOf(props.move);
    if (!id || props.move.copy) return null;
    const listed = [...rail.threads, ...conversation.list].find((t) => t.id === id);
    return listed?.workspaceId ?? null;
  };
  /** Building needs a folder, now and later. */
  const needsFolder = () => {
    const id = threadOf(props.move);
    const listed = [...rail.threads, ...conversation.list].find((t) => t.id === id);
    return !!props.move.build || (listed?.origin ?? "browse") === "build";
  };
  const choices = () => [
    ...(needsFolder() ? [] : homes(fromProjectId())),
    ...projects(fromProjectId()),
  ];
  const [chosen, setChosen] = createSignal<string | null>(
    choices().length === 0 ? NEW_PROJECT : null,
  );
  const [newName, setNewName] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const makingNew = () => chosen() === NEW_PROJECT;
  const target = () => choices().find((p) => p.id === chosen());
  const ready = () => (makingNew() ? newName().trim().length > 0 : !!target());
  const close = () => setMoving(null);

  const go = async () => {
    if (busy()) return;
    if (makingNew()) {
      const clean = newName().trim();
      if (!clean) {
        setError("Give the project a name.");
        newNameInput?.focus();
        return;
      }
      setBusy(true);
      setError(null);
      try {
        const made = await makeProject(clean);
        await moveTo(made, props.move, props.actions);
        close();
      } catch (e) {
        setError(e instanceof AppError ? e.message : "That did not work. Try again.");
        setBusy(false);
      }
      return;
    }
    const to = target();
    if (!to) return;
    setBusy(true);
    setError(null);
    try {
      await moveTo(await to.get(), props.move, props.actions);
      close();
    } catch (e) {
      setError(e instanceof AppError ? e.message : "That did not work. Try again.");
      setBusy(false);
    }
  };
  const folder = async () => {
    const picked = await pickFolder();
    if (picked) setChosen(picked.id);
  };
  const said = () => {
    const kept =
      "Its messages and the pages in them go along and are kept from then on. Your tabs stay here.";
    if (props.move.copy) {
      return "Building needs a project folder. A copy of the messages goes there. This conversation stays here.";
    }
    if (!threadOf(props.move)) return "Building changes files, so it needs a project folder.";
    return props.move.build ? `Building needs a project folder. ${kept}` : kept;
  };
  const verb = () =>
    !threadOf(props.move)
      ? "Open in Build"
      : props.move.copy
        ? "Copy and go to Build"
        : props.move.build
          ? "Move and go to Build"
          : "Move conversation";
  const title = () =>
    !threadOf(props.move)
      ? "Choose a project"
      : props.move.copy
        ? "Copy this conversation to a project"
        : "Move this conversation";

  return (
    <Dialog
      open
      title={title()}
      onClose={close}
      footer={
        <>
          <Button class="pa-start" icon="folder" kind="quiet" onClick={() => void folder()}>
            Choose a folder…
          </Button>
          <Button kind="quiet" onClick={close}>
            Cancel
          </Button>
          <Button kind="primary" type="submit" form={form} disabled={!ready() || busy()}>
            {verb()}
          </Button>
        </>
      }
    >
      <form
        id={form}
        class="pa-form"
        onSubmit={(e) => {
          e.preventDefault();
          void go();
        }}
      >
        <p>{said()}</p>
        <fieldset class="pa-rows">
          <legend class="ui-hidden">Project</legend>
          <For each={choices()}>
            {(p, i) => (
              <label class="pa-row">
                <input
                  type="radio"
                  name={`${form}-project`}
                  autofocus={i() === 0}
                  checked={chosen() === p.id}
                  onChange={() => {
                    setChosen(p.id);
                    setError(null);
                  }}
                />
                <span>{p.name}</span>
                <small>{p.detail}</small>
              </label>
            )}
          </For>
          <label class="pa-row">
            <input
              type="radio"
              name={`${form}-project`}
              checked={makingNew()}
              onChange={() => {
                setChosen(NEW_PROJECT);
                setError(null);
                queueMicrotask(() => newNameInput?.focus());
              }}
            />
            <span>New project</span>
            <small>In Nagi's projects folder</small>
          </label>
          <Show when={makingNew()}>
            <div class="pa-new-name">
              <input
                ref={newNameInput}
                type="text"
                autofocus={choices().length === 0}
                aria-label="Name of the new project"
                placeholder="Tide tables"
                autocomplete="off"
                maxLength={60}
                value={newName()}
                onInput={(e) => {
                  setNewName(e.currentTarget.value);
                  setError(null);
                }}
              />
            </div>
          </Show>
        </fieldset>
        <Show when={error()}>
          <p class="pa-problem" role="alert">
            {error()}
          </p>
        </Show>
      </form>
    </Dialog>
  );
}

/** Asks which project a conversation goes to. Mounted once by the shell. */
export function MoveConversation(props: { actions: ShellActions }) {
  return (
    <Show when={moving()} keyed>
      {(move) => <Choose move={move} actions={props.actions} />}
    </Show>
  );
}
