import { open } from "@tauri-apps/plugin-dialog";
import { createSignal, onMount, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { GENERAL } from "../../lib/prefs/use";
import { Button, Dialog } from "../../ui";
import { Notes, showAllNews } from "../news";
import { attempt, saveSection } from "../shell/data";
import { BringDialog } from "../welcome/BringDialog";
import { showWelcome } from "../welcome/state";
import { T3Dialog } from "../welcome/T3Dialog";
import { DefaultBrowser } from "./DefaultBrowser";
import { Choice, Group, Row, Toggle } from "./parts";
import { Sites } from "./Sites";
import { closeSettings, openSettings } from "./state";
import { doing, failed, installUpdate, lookForUpdate, percent, setUpdate, update } from "./updates";

const STARTUP = [
  { value: "greeting", label: "Show the greeting" },
  { value: "resume", label: "Continue where you left off" },
] as const;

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
  let row!: HTMLSpanElement;
  const look = async () => {
    setLooked(await lookForUpdate());
    // The button that was pressed gives way to another, which takes the keyboard over.
    queueMicrotask(() => {
      if (document.activeElement === document.body) row.querySelector("button")?.focus();
    });
  };
  return (
    <>
      <Row
        label={`Nagi ${update()?.current ?? ""}`}
        also="update version new release upgrade about"
        note={<span role="status">{note()}</span>}
      >
        <span class="se-now" ref={row}>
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
        </span>
      </Row>
      <Dialog
        open={asking()}
        size="medium"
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
          <Notes version={found()?.version ?? ""} text={found()?.notes ?? ""} />
        </Show>
      </Dialog>
    </>
  );
}

export function GeneralSettings() {
  const general = () => settings()?.general ?? GENERAL;
  const [bringing, setBringing] = createSignal(false);
  const [fetching, setFetching] = createSignal(false);
  /** Only for someone who has T3 Code. */
  const [t3, setT3] = createSignal(false);
  onMount(
    () =>
      void call("bring_t3_here")
        .then((here) => setT3(here === true))
        .catch(() => {}),
  );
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
          note="When off, a project begins with one new tab and your pinned ones, the first time you open it after starting Nagi. Reopen closed tab brings the others back."
          also="restore session startup"
          on={general().restoreTabs}
          set={(restoreTabs) => void saveSection("general", { restoreTabs })}
        />
        <DefaultBrowser />
        <Row
          label="The welcome"
          note="The questions Nagi asked when you first opened it."
          also="onboarding setup first start tour"
        >
          <Button
            onClick={() => {
              closeSettings();
              showWelcome();
            }}
          >
            Show it again
          </Button>
        </Row>
      </Group>
      <Group title="Bookmarks">
        <Row label="Your bookmarks" also="favourites favorites folders list">
          <Button onClick={() => openSettings("general", "bookmarks")}>Show bookmarks</Button>
        </Row>
        <Row
          label="From another browser"
          note="Copies bookmarks and history from a browser on this computer, or bookmarks from a file."
          also="import bookmarks history chrome firefox edge brave opera zen migrate html"
        >
          <Button onClick={() => setBringing(true)}>Bring over…</Button>
        </Row>
        <BringDialog open={bringing()} onClose={() => setBringing(false)} />
      </Group>
      <Show when={t3()}>
        <Group title="Conversations">
          <Row
            label="From T3 Code"
            note="Copies the threads you choose, to read or carry on with here."
            also="import threads conversations history t3code migrate bring"
          >
            <Button onClick={() => setFetching(true)}>Choose threads…</Button>
          </Row>
          <T3Dialog open={fetching()} onClose={() => setFetching(false)} />
        </Group>
      </Show>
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
        <Row
          label="What's new"
          note="What each version of Nagi brought."
          also="changelog release notes history changes"
        >
          <Button onClick={showAllNews}>Show</Button>
        </Row>
        <Toggle
          label="Look for new versions"
          note="Asks GitHub when Nagi starts and once a day. Nothing is downloaded until you choose to update."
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
