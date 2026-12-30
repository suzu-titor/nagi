import { For, Show } from "solid-js";
import { Button } from "../../ui";
import { Group, Row, Toggle } from "../settings/parts";
import { when } from "../shell/sites";
import { Badge } from "./Badge";
import { add, current, setEditing, switchTo, type User, update, users } from "./state";
import "./users.css";

export function UserSettings() {
  const note = (u: User) => {
    if (u.id === current()?.id) return "Open now";
    return u.used ? `Last here ${when(u.used)}` : "Not opened yet";
  };
  return (
    <>
      <Group
        title="On this computer"
        note="Each user keeps their own modes, projects, notebooks, conversations, history, website sign-ins and settings on this computer. Add or switch users here, from the user mark on the start screen, or from the More menu. Users stay separate, not secret: anyone using this Windows account can open any user, and assistants such as Claude Code keep one sign-in for everybody."
      >
        <For each={users()?.users}>
          {(u) => (
            <div class="st-row" data-setting={`${u.name} user profile person account`}>
              <div class="st-name user-row">
                <Badge user={u} />
                <div>
                  <span>{u.name}</span>
                  <p>{note(u)}</p>
                </div>
              </div>
              <div class="st-control">
                <Show when={u.id !== current()?.id}>
                  <Button aria-label={`Switch to ${u.name}`} onClick={() => void switchTo(u)}>
                    Switch
                  </Button>
                </Show>
                <Button aria-label={`Edit ${u.name}`} onClick={() => setEditing(u)}>
                  Edit
                </Button>
              </div>
            </div>
          )}
        </For>
        <Row
          label="Someone else"
          also="add new user profile person account"
          note="They start with the welcome, as after installing."
        >
          <Button onClick={add}>Add user</Button>
        </Row>
      </Group>
      <Show when={(users()?.users.length ?? 0) > 1}>
        <Group title="Opening Nagi">
          <Toggle
            label="Ask who is here when Nagi opens"
            also="choose user start profile"
            note="Otherwise Nagi opens for whoever used it last."
            on={users()?.ask ?? false}
            set={(on) => void update({ kind: "ask", on })}
          />
        </Group>
      </Show>
    </>
  );
}
