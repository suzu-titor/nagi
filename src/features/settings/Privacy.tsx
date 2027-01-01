import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import type { ShieldStatus, TrackingLevel } from "../../lib/commands/system";
import { ownChromium } from "../../lib/edition";
import { call, on } from "../../lib/ipc";
import { PRIVACY } from "../../lib/prefs/use";
import { Button, rowsMove } from "../../ui";
import { saveSection } from "../shell/data";
import { ClearData } from "./ClearData";
import { DangerousSitesSettings } from "./DangerousSites";
import { PasswordSettings } from "./Passwords";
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
  const [shield, setShield] = createSignal<ShieldStatus | null>(null);
  const [rules, setRules] = createSignal("");
  const [problem, setProblem] = createSignal("");
  const loadShield = () =>
    void call("shield_status")
      .then((status) => {
        setShield(status);
        setRules(status.custom);
        setProblem("");
      })
      .catch(() => setProblem("Couldn't read what Mist is set to."));
  // Mist can be turned off from the address field of another window.
  const hears = on("shield:changed", setShield);
  onCleanup(() => void hears.then((stop) => stop()));
  const keep = (work: Promise<ShieldStatus>) =>
    void work
      .then((status) => {
        setShield(status);
        setProblem("");
      })
      .catch(() => setProblem("Couldn't save that."));
  onMount(loadShield);
  const when = (ms: number | null) =>
    ms
      ? new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" })
      : "Not fetched yet";
  const kept = () =>
    KEPT.some((k) => k.value === privacy().historyDays)
      ? KEPT
      : [{ value: privacy().historyDays, label: `${privacy().historyDays} days` }, ...KEPT];
  const level = () => LEVELS.find((l) => l.value === privacy().tracking) ?? LEVELS[2];
  return (
    <>
      <Group title="Browsing data">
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
      <PasswordSettings />
      <Group title="Mist">
        <Toggle
          label="Stop ads and trackers"
          note="Pages still load; ads and known trackers do not. The shield in the address field shows what was stopped."
          also="adblocker ad blocker block shield privacy report"
          on={shield()?.on ?? true}
          set={(on) => {
            const before = shield();
            if (before) setShield({ ...before, on });
            const work = call("shield_set_on", { on });
            work.catch(() => setShield(before));
            keep(work);
          }}
        />
        <Row
          label="Sites where it is off"
          note="These sites load their ads until you turn Mist back on."
          also="allowlist exceptions per site"
        >
          <Show when={shield()?.sitesOff.length === 0}>
            <span class="se-state">None</span>
          </Show>
        </Row>
        <Show when={(shield()?.sitesOff.length ?? 0) > 0}>
          <ul ref={rowsMove} class="se-sites">
            <For each={shield()?.sitesOff}>
              {(origin) => (
                <li>
                  <span>{origin.replace(/^https?:\/\//, "")}</span>
                  <Button onClick={() => keep(call("shield_set_site", { origin, on: true }))}>
                    Turn on
                  </Button>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Row
          label="Lists"
          note="Fetched from their official addresses. Nothing about you goes along."
        >
          <Button
            disabled={shield()?.on === false}
            title={shield()?.on === false ? "Turn Mist on to fetch lists" : undefined}
            onClick={() => keep(call("shield_update"))}
          >
            Update now
          </Button>
        </Row>
        <ul ref={rowsMove} class="se-sites">
          <For each={shield()?.lists ?? []}>
            {(list) => (
              <li>
                <span>{list.title}</span>
                <small class="se-when">
                  {list.shipped ? "Ships with Nagi" : when(list.fetchedAt)}
                </small>
              </li>
            )}
          </For>
        </ul>
        <Row label="Own rules" note="One filter per line, in the same form as the lists." wide>
          <textarea
            class="st-rules"
            aria-label="Own rules"
            rows={5}
            value={rules()}
            onInput={(e) => setRules(e.currentTarget.value)}
            onBlur={() => keep(call("shield_set_custom", { text: rules() }))}
          />
        </Row>
        <Show when={problem()}>
          <p class="se-problem" role="alert">
            {problem()}
          </p>
        </Show>
      </Group>
      <Show
        when={!ownChromium()}
        fallback={
          <Group title="Dangerous sites">
            <Row
              label="Warn about dangerous sites and downloads"
              note="Microsoft SmartScreen is not in this edition. Nagi does not check addresses or downloads with Microsoft."
              also="smartscreen phishing malware unsafe dangerous sites downloads protection security"
            >
              <span />
            </Row>
          </Group>
        }
      >
        <DangerousSitesSettings />
      </Show>
      <Group title="Sites">
        <Show
          when={ownChromium()}
          fallback={
            <Choice
              label="Tracking prevention"
              note={level()?.note}
              also="trackers ads third party cookies"
              value={privacy().tracking}
              options={LEVELS}
              set={(tracking) => void saveSection("privacy", { tracking })}
            />
          }
        >
          <Choice
            label="Tracking prevention"
            note={
              privacy().tracking === "strict"
                ? "Other sites may not keep cookies in a page. Nagi's own blocker still stops listed trackers. Microsoft's tracker lists are not in this edition."
                : "Other sites may keep cookies. Nagi's own blocker still stops listed trackers. Microsoft's tracker lists are not in this edition."
            }
            also="trackers ads third party cookies"
            value={privacy().tracking}
            options={LEVELS}
            set={(tracking) => void saveSection("privacy", { tracking })}
          />
        </Show>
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
