import { open } from "@tauri-apps/plugin-dialog";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import type { DefaultBrowserStatus } from "../../lib/commands/system";
import { call } from "../../lib/ipc";
import { GENERAL } from "../../lib/prefs/use";
import { Button, Dialog, showToast } from "../../ui";
import { attempt, saveSection } from "../shell/data";
import { Choice, Group, Row, Toggle } from "./parts";
import { Sites } from "./Sites";
import { openSettings } from "./state";
import { doing, failed, installUpdate, lookForUpdate, percent, setUpdate, update } from "./updates";

const STARTUP = [
  { value: "greeting", label: "Show the greeting" },
  { value: "resume", label: "Continue where you left off" },
] as const;

/** Whether Windows opens links in Nagi. Only Windows can make it so, and the person asks it. */
function DefaultBrowser() {
  const [status, setStatus] = createSignal<DefaultBrowserStatus | null>(null);
  const refresh = () =>
    void call("default_browser_status")
      .then(setStatus)
      .catch(() => setStatus(null));
  onMount(() => {
    refresh();
    // Back from Windows Settings, the answer may have changed.
    addEventListener("focus", refresh);
    onCleanup(() => removeEventListener("focus", refresh));
  });

  const choose = () =>
    void attempt("Couldn't ask Windows", async () => {
      setStatus(await call("default_browser_register"));
      await call("default_browser_open_settings");
      showToast("In Windows Settings, choose Nagi for HTTP and HTTPS.");
    });
  const leave = () =>
    void attempt("Couldn't take Nagi off the list", async () => {
      setStatus(await call("default_browser_unregister"));
    });
  const note = () => {
    const now = status();
    if (!now) return "Windows did not answer.";
    if (now.isDefault) return "Nagi opens links from other programs.";
    return now.registered
      ? "Another browser is the default. Choose Nagi for HTTP and HTTPS in Windows Settings."
      : "Links from other programs open in another browser.";
  };

  return (
    <Row label="Default browser" also="windows links http https" note={note()}>
      <Show when={status()}>
        {(now) => (
          <>
            <Show when={now().registered}>
              <Button kind="quiet" onClick={leave}>
                Take off Windows' list
              </Button>
            </Show>
            <Show when={!now().isDefault} fallback={<span class="se-state">Default</span>}>
              <Button onClick={choose}>Make default</Button>
            </Show>
          </>
        )}
      </Show>
    </Row>
  );
}

function DownloadFolder() {
  const [fallback, setFallback] = createSignal("");
  onMount(
    () =>
      void call("downloads_default_dir")
        .then(setFallback)
        .catch(() => {}),
  );
  const chosen = () => settings()?.general.downloads ?? null;
  const change = () =>
    void attempt("Couldn't choose that folder", async () => {
      const path = await open({
        directory: true,
        multiple: false,
        title: "Choose where downloads are saved",
      });
      if (typeof path === "string") await saveSection("general", { downloads: path });
    });
  return (
    <Row
      label="Save downloads to"
      also="folder location directory files"
      note={<span class="se-path">{chosen() ?? (fallback() || "Your Downloads folder")}</span>}
    >
      <Show when={chosen()}>
        <Button kind="quiet" onClick={() => void saveSection("general", { downloads: null })}>
          Use Downloads
        </Button>
      </Show>
      <Button onClick={change}>Change…</Button>
    </Row>
  );
}

/** Which Nagi this is, and the way to the next one. */
function Version() {
  const [looked, setLooked] = createSignal(false);
  const [asking, setAsking] = createSignal(false);
  onMount(() => {
    if (!update()) {
      void call("update_status")
        .then((now) => update() ?? setUpdate(now))
        .catch(() => {});
    }
  });
  const found = () => update()?.found ?? null;
  const note = () => {
    if (doing() === "asking") return "Asking GitHub…";
    if (doing() === "fetching") return `Downloading, ${percent()}%`;
    if (doing() === "installing") return "Closing Nagi to update it…";
    const why = failed();
    if (why) return why;
    const next = found();
    if (next) return `Nagi ${next.version} is out.`;
    return looked() ? "This is the newest version." : undefined;
  };
  const look = async () => setLooked(await lookForUpdate());
  return (
    <>
      <Row
        label={`Nagi ${update()?.current ?? ""}`}
        also="update version new release upgrade about"
        note={<span role="status">{note()}</span>}
      >
        <Show
          when={found()}
          fallback={
            <Button disabled={doing() !== null} onClick={() => void look()}>
              Check now
            </Button>
          }
        >
          <Button kind="primary" disabled={doing() !== null} onClick={() => setAsking(true)}>
            Update…
          </Button>
        </Show>
      </Row>
      <Dialog
        open={asking()}
        title={`Update to Nagi ${found()?.version ?? ""}?`}
        onClose={() => setAsking(false)}
        footer={
          <>
            <Button kind="quiet" onClick={() => setAsking(false)}>
              Not now
            </Button>
            <Button
              kind="primary"
              autofocus
              onClick={() => {
                setAsking(false);
                void installUpdate();
              }}
            >
              Update and restart
            </Button>
          </>
        }
      >
        <p>
          Nagi downloads it, closes, and opens again. Your tabs and notes are kept. Agents that are
          still working stop.
        </p>
        <Show when={found()?.notes}>
          <h3 class="se-new">New in {found()?.version}</h3>
          <p class="se-notes">{found()?.notes}</p>
        </Show>
      </Dialog>
    </>
  );
}

export function GeneralSettings() {
  const general = () => settings()?.general ?? GENERAL;
  return (
    <>
      <Group title="Starting">
        <Choice
          label="When Nagi opens"
          also="startup start launch resume restore session"
          value={general().startup}
          options={STARTUP}
          set={(startup) => void saveSection("general", { startup })}
        />
        <Toggle
          label="Bring back open tabs"
          note="When off, a project opens with one new tab and your pinned ones. Reopen closed tab brings the others back."
          also="restore session startup"
          on={general().restoreTabs}
          set={(restoreTabs) => void saveSection("general", { restoreTabs })}
        />
        <DefaultBrowser />
      </Group>
      <Group title="Downloads">
        <DownloadFolder />
        <Toggle
          label="Ask where to save each file"
          also="download save as prompt location"
          on={general().askWhereToSave}
          set={(askWhereToSave) => void saveSection("general", { askWhereToSave })}
        />
        <Row label="Downloaded files" also="downloads history list">
          <Button onClick={() => openSettings("general", "downloads")}>Show downloads</Button>
        </Row>
      </Group>
      <Group title="Updates">
        <Version />
        <Toggle
          label="Look for new versions"
          note="Asks GitHub once a day. Nothing is downloaded until you choose to update."
          also="automatic update check"
          on={general().updates}
          set={(updates) => void saveSection("general", { updates })}
        />
      </Group>
      <Group title="Pinned sites">
        <Sites
          list="pinnedSites"
          add="Pin a site"
          empty="Pinned sites stay in the sidebar of every project."
        />
      </Group>
    </>
  );
}
