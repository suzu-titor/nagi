import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { AppError, call, on } from "../../lib/ipc";
import { Button, Dialog, showToast } from "../../ui";
import { Choice, Group, Row, Toggle } from "../settings/parts";

const languages = {
  auto: "Automatic",
  ar: "Arabic",
  zh: "Chinese",
  nl: "Dutch",
  en: "English",
  fr: "French",
  de: "German",
  hi: "Hindi",
  it: "Italian",
  ja: "Japanese",
  ko: "Korean",
  fa: "Persian",
  pl: "Polish",
  pt: "Portuguese",
  ru: "Russian",
  es: "Spanish",
  tr: "Turkish",
  uk: "Ukrainian",
};
function preference(key: string, fallback: string) {
  const name = `dictation.${key}`;
  const [value, set] = createSignal(globalThis.localStorage?.getItem(name) ?? fallback);
  function save(next: string) {
    try {
      localStorage.setItem(name, next);
      set(next);
    } catch {
      showToast("Could not save the dictation setting. Check your disk space.", { error: true });
    }
  }
  return [value, save] as const;
}
const [mode, setMode] = preference("enabled", "on");
export const enabled = () => mode() === "on";
export const [language, setLanguage] = preference("language", "auto");
const [installed, setInstalled] = createSignal(false);
export async function available() {
  const present = await call("dictation_model");
  setInstalled(present);
  return present;
}
export function problem(error: unknown) {
  showToast(
    error instanceof AppError && error.code !== "internal" && error.code !== "io"
      ? error.message
      : "Could not use Whisper. Check your connection and disk space, then try again.",
    { error: true },
  );
}

export function Download(props: { open: boolean; close: () => void }) {
  const [progress, setProgress] = createSignal<number | null>(null);
  let cancelled = false;
  function close() {
    if (progress() !== null) {
      cancelled = true;
      void call("dictation_cancel").catch(problem);
    }
    props.close();
  }
  onCleanup(() => {
    if (progress() !== null) close();
  });
  async function download() {
    if (progress() !== null) return;
    cancelled = false;
    setProgress(0);
    let off: (() => void) | undefined;
    try {
      off = await on("dictation-progress", setProgress);
      if (cancelled) return;
      await call("dictation_download");
      setInstalled(true);
      if (!cancelled) showToast("Whisper is ready. Select the microphone to dictate.");
      props.close();
    } catch (e) {
      if (!cancelled) problem(e);
    } finally {
      off?.();
      setProgress(null);
    }
  }
  return (
    <Dialog
      title="Download Whisper?"
      open={props.open}
      onClose={close}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button kind="primary" disabled={progress() !== null} onClick={download}>
            Download
          </Button>
        </>
      }
    >
      <p>
        Download the multilingual Whisper Base model (60 MB) from ggerganov/whisper.cpp on Hugging
        Face once. Nagi turns speech into text on this PC. It never saves or uploads your audio.
      </p>
      <Show when={progress() !== null}>
        <p role="status">Downloading Whisper, {progress()}%</p>
      </Show>
    </Dialog>
  );
}

export function DictationSettings() {
  const [open, setOpen] = createSignal(false);
  onMount(() => {
    void available().catch(problem);
  });
  async function remove() {
    try {
      await call("dictation_delete");
      setInstalled(false);
    } catch (e) {
      problem(e);
    }
  }
  return (
    <Group title="Dictation">
      <Toggle
        label="Show the microphone in message boxes"
        also="dictation speech voice"
        on={enabled()}
        set={(v) => setMode(v ? "on" : "off")}
      />
      <Choice
        label="Spoken language"
        also="dictation"
        value={language()}
        options={Object.entries(languages).map(([value, label]) => ({ value, label }))}
        set={setLanguage}
      />
      <Row
        label="Whisper Base (60 MB)"
        also="dictation model"
        note={
          installed()
            ? "Saved on this PC. Deleting it keeps your drafts."
            : "Download once to dictate on this PC."
        }
      >
        <Show when={installed()} fallback={<Button onClick={() => setOpen(true)}>Download</Button>}>
          <Button onClick={remove}>Delete</Button>
        </Show>
      </Row>
      <Download open={open()} close={() => setOpen(false)} />
    </Group>
  );
}
