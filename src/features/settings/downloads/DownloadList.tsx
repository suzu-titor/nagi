import { For, onMount, Show } from "solid-js";
import type { Download } from "../../../lib/commands/system";
import { Button, Icon, rowsMove } from "../../../ui";
import { act, downloads, forget, refreshDownloads, running, status } from "./store";
import "./downloads.css";

function Item(props: { download: Download }) {
  const d = () => props.download;
  const word = (label: string, run: () => void) => (
    <Button kind="quiet" data-size="small" aria-label={`${label}: ${d().fileName}`} onClick={run}>
      {label}
    </Button>
  );
  return (
    <li class="dl-item" data-state={d().state}>
      <Icon name="file" />
      <div class="dl-main">
        <span class="dl-name" title={d().path}>
          {d().fileName}
        </span>
        <span class="dl-state">{status(d())}</span>
        <Show when={running(d())}>
          {/* As a property the value takes nothing but a number, and the length can be unknown. */}
          <Show
            when={d().totalBytes}
            fallback={<progress class="dl-progress" aria-label={`${d().fileName} downloaded`} />}
          >
            {(total) => (
              <progress
                class="dl-progress"
                aria-label={`${d().fileName} downloaded`}
                max={total()}
                value={d().bytesReceived}
              />
            )}
          </Show>
        </Show>
      </div>
      <div class="dl-actions">
        <Show when={d().state === "in_progress"}>
          {word("Pause", () => act("download_pause", d()))}
        </Show>
        <Show when={(d().state === "paused" || d().state === "failed") && d().canResume}>
          {word("Resume", () => act("download_resume", d()))}
        </Show>
        <Show when={running(d())}>{word("Cancel", () => act("download_cancel", d()))}</Show>
        <Show when={d().state === "completed" && d().fileExists}>
          {word("Open", () => act("download_open", d()))}
          {word("Show in folder", () => act("download_show", d()))}
        </Show>
        <Show when={!running(d())}>{word("Remove", () => forget([d()]))}</Show>
      </div>
    </li>
  );
}

export function DownloadList(props: { items: Download[] }) {
  return (
    <ul ref={rowsMove} class="dl-list">
      <For each={props.items} fallback={<li class="se-empty">No downloads yet.</li>}>
        {(download) => <Item download={download} />}
      </For>
    </ul>
  );
}

/** The whole list, as a page in Settings. */
export function Downloads() {
  onMount(() => void refreshDownloads());
  return (
    <>
      <DownloadList items={downloads()} />
      <Show when={downloads().some((d) => !running(d))}>
        <div class="se-actions">
          <Button onClick={() => forget(downloads())}>Clear finished from the list</Button>
        </div>
      </Show>
    </>
  );
}
