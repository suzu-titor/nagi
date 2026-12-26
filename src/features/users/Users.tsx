import { createSignal, For, onMount, Show } from "solid-js";
import { Button, Dialog, openMenu } from "../../ui";
import { Group, Row, Toggle } from "../settings/parts";
import {
  add,
  current,
  editing,
  label,
  menu,
  setEditing,
  setWarning,
  switchTo,
  type User,
  update,
  users,
  warning,
  working,
} from "./state";
import "./users.css";

export function UserMark() {
  return (
    <Show when={current()}>
      {(u) => (
        <button
          type="button"
          class="user-mark"
          aria-haspopup="menu"
          aria-label={`Users, ${u().name}`}
          onClick={(e) => openMenu(e.currentTarget, "Users", menu(), "end")}
        >
          {label(u())}
        </button>
      )}
    </Show>
  );
}

export function Chooser() {
  let list!: HTMLDivElement;
  onMount(() => list.querySelector("button")?.focus());
  return (
    <main class="user-chooser">
      <div ref={list}>
        <h1>Who is here?</h1>
        <For each={users()?.users}>
          {(user) => (
            <Button kind="quiet" disabled={working()} onClick={() => void switchTo(user)}>
              {label(user)}
            </Button>
          )}
        </For>
      </div>
    </main>
  );
}

export function UserSettings() {
  return (
    <Group
      title="On this computer"
      note="Each user has their own projects, notes, settings and website sign-ins. Anyone with this Windows account can open any user."
    >
      <For each={users()?.users}>
        {(u) => (
          <Row label={label(u)} note={u.id === current()?.id ? "In use" : undefined}>
            <Show when={u.id !== current()?.id}>
              <Button disabled={working()} onClick={() => void switchTo(u)}>
                Switch
              </Button>
            </Show>
            <Button onClick={() => setEditing(u)}>Edit</Button>
          </Row>
        )}
      </For>
      <Row label="Another user" also="new profile">
        <Button onClick={add}>Add user</Button>
      </Row>
      <Toggle
        label="Ask who is here when Nagi opens"
        on={users()?.ask ?? false}
        disabled={working()}
        set={(on) => void update({ kind: "ask", on })}
      />
    </Group>
  );
}

const symbols = ["●", "◇", "✳", "▲", "✦", "☾"];
function Edit(props: { user: User }) {
  const u = props.user;
  const [name, setName] = createSignal(u.name);
  const [symbol, setSymbol] = createSignal(u.symbol);
  const [remove, setRemove] = createSignal(false);
  const close = () => setEditing(undefined);
  const save = async () => {
    if (!name().trim()) return;
    if (await update({ kind: "save", id: u.id || null, name: name().trim(), symbol: symbol() }))
      close();
  };
  const discard = async () => {
    if (await update({ kind: "delete", id: u.id })) close();
  };
  return (
    <Show
      when={!remove()}
      fallback={
        <Dialog
          open
          title={`Delete ${u.name}?`}
          onClose={() => setRemove(false)}
          footer={
            <>
              <Button autofocus onClick={() => setRemove(false)}>
                Cancel
              </Button>
              <Button kind="danger" disabled={working()} onClick={() => void discard()}>
                Move to Recycle Bin
              </Button>
            </>
          }
        >
          <p>
            This moves their Nagi data, including notes, chats, history, saved sign-ins, settings
            and sample projects, to the Recycle Bin. Project folders and downloads outside Nagi stay
            where they are.
          </p>
        </Dialog>
      }
    >
      <Dialog
        open
        title={u.id ? "Edit user" : "Add user"}
        onClose={close}
        footer={
          <>
            <Button kind="quiet" onClick={close}>
              Cancel
            </Button>
            <Button
              kind="primary"
              disabled={!name().trim() || working()}
              onClick={() => void save()}
            >
              {u.id ? "Save" : "Add"}
            </Button>
          </>
        }
      >
        <form
          class="user-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label>
            Name
            <input
              class="ui-input"
              ref={(el) => el.setAttribute("autofocus", "")}
              maxLength={40}
              value={name()}
              onInput={(e) => setName(e.currentTarget.value)}
            />
          </label>
          <label>
            Symbol
            <select class="ui-select" onChange={(e) => setSymbol(e.currentTarget.value)}>
              <For each={symbols}>{(s) => <option selected={s === symbol()}>{s}</option>}</For>
            </select>
          </label>
        </form>
        <Show when={u.id}>
          <Show
            when={u.id !== "first" && u.id !== current()?.id}
            fallback={
              <p>
                {u.id === "first"
                  ? "The first user keeps the original data folder, so you can’t delete them."
                  : "Switch to another user before deleting this one."}
              </p>
            }
          >
            <Button kind="quiet" onClick={() => setRemove(true)}>
              Delete user
            </Button>
          </Show>
        </Show>
      </Dialog>
    </Show>
  );
}

export function UserDialogs() {
  return (
    <>
      <Show when={editing()} keyed>
        {(user) => <Edit user={user} />}
      </Show>
      <Show when={warning()}>
        {(user) => (
          <Dialog
            open
            title={`Switch to ${user().name}?`}
            onClose={() => setWarning(undefined)}
            footer={
              <>
                <Button autofocus onClick={() => setWarning(undefined)}>
                  Wait
                </Button>
                <Button
                  kind="danger"
                  disabled={working()}
                  onClick={() => void switchTo(user(), true)}
                >
                  Stop and switch
                </Button>
              </>
            }
          >
            <p>
              Agents, research or downloads are still active. Switching stops them and restarts
              Nagi. You can wait and switch again when they finish.
            </p>
          </Dialog>
        )}
      </Show>
    </>
  );
}
