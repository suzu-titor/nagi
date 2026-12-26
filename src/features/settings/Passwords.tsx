/** Who keeps passwords, and what can be done with the one that does. */
import { createSignal, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { PRIVACY } from "../../lib/prefs/use";
import { Button, Dialog, showToast } from "../../ui";
import { KEEPERS, keeperChoice, sayStage, usePasswords } from "../passwords/keepers";
import { attempt, saveSection } from "../shell/data";
import { Choice, Group, Row } from "./parts";

const OPTIONS = KEEPERS.map((k) => ({ value: k.id, label: k.name }));

export function PasswordSettings() {
  const [asking, setAsking] = createSignal(false);
  const { status, retry } = usePasswords();
  const kept = () => keeperChoice((settings()?.privacy ?? PRIVACY).passwords);
  const now = () => (status()?.keeper === kept().id ? status() : null);
  const forget = () =>
    void attempt("Couldn't forget them", async () => {
      await call("passwords_forget");
      showToast("Nagi forgot the passwords it had saved.");
    });
  return (
    <Group title="Passwords">
      <Choice
        label="Keep passwords in"
        note={kept().note}
        also="password manager autofill autosave bitwarden 1password proton pass login sign in extension"
        value={kept().id}
        options={OPTIONS}
        set={(passwords) => void saveSection("privacy", { passwords })}
      />
      <Show when={kept().manager}>
        <Row label={kept().name} note={<span role="status">{sayStage(now())}</span>}>
          <Show
            when={now()?.stage === "failed"}
            fallback={
              <Button
                disabled={now()?.stage !== "here"}
                onClick={() =>
                  void attempt(`Couldn't open ${kept().name}`, () => call("passwords_open"))
                }
              >
                Open
              </Button>
            }
          >
            <Button onClick={retry}>Try again</Button>
          </Show>
        </Row>
      </Show>
      <Row
        label="Passwords saved in Nagi"
        note="They stay on this computer until you remove them, whoever keeps the new ones."
        also="delete remove forget saved passwords"
      >
        <Button onClick={() => setAsking(true)}>Forget all…</Button>
      </Row>
      <Dialog
        open={asking()}
        title="Forget every saved password?"
        onClose={() => setAsking(false)}
        footer={
          <>
            <Button kind="quiet" autofocus onClick={() => setAsking(false)}>
              Keep them
            </Button>
            <Button
              kind="danger"
              onClick={() => {
                setAsking(false);
                forget();
              }}
            >
              Forget all
            </Button>
          </>
        }
      >
        <p>
          Nagi deletes the passwords it saved on this computer. Those in a password manager are not
          touched. This can't be undone.
        </p>
      </Dialog>
    </Group>
  );
}
