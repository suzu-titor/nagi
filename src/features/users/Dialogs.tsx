import { createSignal, For, Show } from "solid-js";
import { Button, Dialog, showToast } from "../../ui";
import { Badge, SYMBOLS, symbolLabel } from "./Badge";
import {
  current,
  editing,
  setEditing,
  setWarning,
  switchTo,
  type User,
  update,
  users,
  warning,
} from "./state";
import "./users.css";

const close = () => setEditing(undefined);

function Edit(props: { user: User }) {
  const u = props.user;
  const [name, setName] = createSignal(u.name);
  const [symbol, setSymbol] = createSignal(u.symbol);
  const [removing, setRemoving] = createSignal(false);
  const save = async () => {
    const wanted = name().trim();
    if (!wanted) return;
    if (!(await update({ kind: "save", id: u.id || null, name: wanted, symbol: symbol() }))) return;
    close();
    const made = u.id ? undefined : users()?.users.at(-1);
    if (made)
      showToast(`${made.name} was added`, {
        action: { label: "Switch", run: () => void switchTo(made) },
      });
  };
  const remove = async () => {
    if (!(await update({ kind: "delete", id: u.id }))) return;
    close();
    showToast(`${u.name} is in the Recycle Bin`);
  };
  const stays = () => {
    if (u.id === "first")
      return "This is the first user. Their data lies in Nagi’s own folder, which the others are kept in, so they can’t be deleted.";
    if (u.id === current()?.id) return "To delete this user, switch to another one first.";
  };
  return (
    <Show
      when={!removing()}
      fallback={
        <Dialog
          open
          title={`Delete ${u.name}?`}
          onClose={() => setRemoving(false)}
          footer={
            <>
              <Button kind="quiet" autofocus onClick={() => setRemoving(false)}>
                Cancel
              </Button>
              <Button kind="danger" onClick={() => void remove()}>
                Delete {u.name}
              </Button>
            </>
          }
        >
          <div class="user-gone">
            <p>
              Everything Nagi keeps for {u.name} goes to the Recycle Bin: the list of projects,
              notebooks, conversations, sample projects, history, passwords, website sign-ins,
              themes and settings. Changes by agents that were not accepted yet go with it.
            </p>
            <p>
              Project folders and downloads stay where they are. Until the Recycle Bin is emptied,
              you can restore the folder there and start Nagi again.
            </p>
          </div>
        </Dialog>
      }
    >
      <Dialog
        open
        title={u.id ? `Edit ${u.name}` : "Add user"}
        onClose={close}
        footer={
          <>
            <Button kind="quiet" onClick={close}>
              Cancel
            </Button>
            <Button kind="primary" disabled={!name().trim()} onClick={() => void save()}>
              {u.id ? "Save" : "Add user"}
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
              autocomplete="off"
              spellcheck={false}
              value={name()}
              onInput={(e) => setName(e.currentTarget.value)}
            />
          </label>
          <fieldset>
            <legend>Symbol</legend>
            <For each={Object.keys(SYMBOLS)}>
              {(s) => (
                <label title={symbolLabel(s)}>
                  <input
                    type="radio"
                    name="symbol"
                    aria-label={symbolLabel(s)}
                    checked={symbol() === s}
                    onChange={() => setSymbol(s)}
                  />
                  <Badge user={{ symbol: s }} size="large" />
                </label>
              )}
            </For>
          </fieldset>
        </form>
        <Show when={u.id}>
          <div class="user-delete">
            <Show
              when={stays()}
              fallback={
                <Button kind="danger" onClick={() => setRemoving(true)}>
                  Delete user
                </Button>
              }
            >
              <p>{stays()}</p>
            </Show>
          </div>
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
            title={`Switch to ${user().name} now?`}
            onClose={() => setWarning(undefined)}
            footer={
              <>
                <Button kind="quiet" autofocus onClick={() => setWarning(undefined)}>
                  Wait
                </Button>
                <Button kind="danger" onClick={() => void switchTo(user(), true)}>
                  Stop and switch
                </Button>
              </>
            }
          >
            <p>
              An agent, a research or a download is still at work. Switching starts Nagi again and
              stops it. Wait, and switch once it has finished.
            </p>
          </Dialog>
        )}
      </Show>
    </>
  );
}
