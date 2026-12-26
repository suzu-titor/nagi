import { createSignal, onMount, Show } from "solid-js";
import { LANGUAGES, type SpokenLanguage } from "../../lib/prefs/dictation";
import { Button } from "../../ui";
import { Choice, Group, Row, Toggle } from "../settings/parts";
import { saveSection } from "../shell/data";
import { ModelDialog } from "./ModelDialog";
import { deleteModel, dictation, installed, lookForModel, report } from "./model";

const SPOKEN = Object.entries(LANGUAGES).map(([value, label]) => ({
  value: value as SpokenLanguage,
  label,
}));

export function DictationSettings() {
  const [asking, setAsking] = createSignal(false);
  onMount(() => void lookForModel().catch(() => {}));
  const remove = () =>
    deleteModel().catch((e) => report(e, "The speech model could not be deleted. Try again."));
  return (
    <Group title="Dictation">
      <Toggle
        label="Dictate messages"
        note="Shows a microphone in message boxes. What you say becomes text on this PC."
        also="dictation speech voice microphone"
        on={dictation().on}
        set={(on) => void saveSection("dictation", { on })}
      />
      <Choice
        label="Spoken language"
        note="Automatic listens for the language in every phrase, which takes a little longer."
        also="dictation speech voice"
        value={dictation().language}
        options={SPOKEN}
        set={(language) => void saveSection("dictation", { language })}
      />
      <Row
        label="Speech model"
        also="dictation whisper download delete"
        note={
          installed()
            ? "Whisper Base, 60 MB on this PC."
            : "Whisper Base, a download of 60 MB. Dictation needs it."
        }
      >
        <Show
          when={installed()}
          fallback={<Button onClick={() => setAsking(true)}>Download</Button>}
        >
          <Button onClick={() => void remove()}>Delete</Button>
        </Show>
      </Row>
      <ModelDialog open={asking()} onClose={() => setAsking(false)} />
    </Group>
  );
}
