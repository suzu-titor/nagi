import { createSignal } from "solid-js";
import { settings } from "../../lib/app-state";
import type { TrackingLevel } from "../../lib/commands/system";
import { PRIVACY } from "../../lib/prefs/use";
import { Button } from "../../ui";
import { saveSection } from "../shell/data";
import { ClearData } from "./ClearData";
import { Choice, Group, Row, Toggle } from "./parts";
import { openSettings } from "./state";

const KEPT = [
  { value: 7, label: "A week" },
  { value: 30, label: "30 days" },
  { value: 90, label: "90 days" },
  { value: 365, label: "A year" },
  { value: 0, label: "Until I clear it" },
];

const LEVELS: { value: TrackingLevel; label: string; note: string }[] = [
  {
    value: "off",
    label: "Off",
    note: "Nothing is blocked. Sites can follow you with their trackers.",
  },
  { value: "basic", label: "Basic", note: "Blocks trackers known to be harmful." },
  {
    value: "balanced",
    label: "Balanced",
    note: "Also blocks trackers from sites you have not visited. Few sites break.",
  },
  {
    value: "strict",
    label: "Strict",
    note: "Blocks most trackers from other sites. Some pages may stop working.",
  },
];

export function PrivacySettings() {
  const privacy = () => settings()?.privacy ?? PRIVACY;
  const [clearing, setClearing] = createSignal(false);
  const kept = () =>
    KEPT.some((k) => k.value === privacy().historyDays)
      ? KEPT
      : [{ value: privacy().historyDays, label: `${privacy().historyDays} days` }, ...KEPT];
  const level = () => LEVELS.find((l) => l.value === privacy().tracking) ?? LEVELS[2];
  return (
    <>
      <Group title="History">
        <Toggle
          label="Keep history"
          note="The pages you visit in tabs are listed on this computer."
          also="private browsing visited pages record"
          on={privacy().history}
          set={(history) => void saveSection("privacy", { history })}
        />
        <Choice
          label="Keep it for"
          note="Older pages and closed tabs are removed by themselves."
          also="history days delete expire retention"
          value={privacy().historyDays}
          options={kept()}
          set={(historyDays) => void saveSection("privacy", { historyDays })}
        />
        <Row label="Your history" also="visited pages search delete">
          <Button onClick={() => openSettings("privacy", "history")}>Show history</Button>
        </Row>
      </Group>
      <Group title="Clearing">
        <Row
          label="Clear browsing data"
          also="delete remove cookies cache history downloads"
          note="History, cookies, cached files and the downloads list."
        >
          <Button onClick={() => setClearing(true)}>Clear…</Button>
        </Row>
        <Toggle
          label="Clear when Nagi closes"
          note="Signs you out of sites each time. Downloaded files stay."
          also="exit quit delete cookies history"
          on={privacy().clearOnClose}
          set={(clearOnClose) => void saveSection("privacy", { clearOnClose })}
        />
      </Group>
      <Group title="Tracking">
        <Choice
          label="Tracking prevention"
          note={level()?.note}
          also="trackers ads third party cookies"
          value={privacy().tracking}
          options={LEVELS}
          set={(tracking) => void saveSection("privacy", { tracking })}
        />
      </Group>
      <Group title="Permissions">
        <Row
          label="Site permissions"
          note="What sites may do, such as use the camera or show notifications."
          also="camera microphone location notifications popups clipboard allow block"
        >
          <Button onClick={() => openSettings("privacy", "permissions")}>Manage</Button>
        </Row>
        <Row
          label="AI access by site"
          also="assistant read pages context never ask"
          note="Which pages may be read when you ask a question."
        >
          <Button onClick={() => openSettings("ai")}>Choose</Button>
        </Row>
      </Group>
      <ClearData open={clearing()} onClose={() => setClearing(false)} />
    </>
  );
}
