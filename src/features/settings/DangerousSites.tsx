/** Warnings about phishing, malware and unsafe downloads, through Microsoft SmartScreen. */
import { createSignal, onMount, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { PRIVACY } from "../../lib/prefs/use";
import { Button } from "../../ui";
import { saveSection } from "../shell/data";
import { restart } from "./Performance";
import { Group, Row, Toggle } from "./parts";

export function DangerousSitesSettings() {
  const privacy = () => settings()?.privacy ?? PRIVACY;
  /** Whether SmartScreen was on when Nagi started. Unknown until the core says. */
  const [running, setRunning] = createSignal<boolean>();
  onMount(
    () =>
      void call("app_startup")
        .then((info) => setRunning(info.smartScreenActive))
        .catch(() => {}),
  );
  const waiting = () => running() !== undefined && running() !== privacy().smartScreen;
  return (
    <Group title="Dangerous sites">
      <Toggle
        label="Warn about dangerous sites and downloads"
        note="Off by default. When on, sends addresses you open and files you download to Microsoft SmartScreen to check for phishing and malware. Takes effect after a restart."
        also="smartscreen phishing malware unsafe dangerous sites downloads protection security"
        on={privacy().smartScreen}
        set={(smartScreen) => void saveSection("privacy", { smartScreen })}
      />
      <Show when={waiting()}>
        <Row
          label="Restart to apply"
          also="smartscreen dangerous sites"
          note="Your tabs come back."
        >
          <Button onClick={() => void restart()}>Restart now</Button>
        </Row>
      </Show>
    </Group>
  );
}
