/**
 * The downloads of this run and before. The bar shows its button once something is
 * downloading now or has been since Nagi started.
 */
import { createSignal } from "solid-js";
import type { Download } from "../../../lib/commands/system";
import { call, on } from "../../../lib/ipc";
import { showToast } from "../../../ui";
import { attempt } from "../../shell/data";

const [downloads, setDownloads] = createSignal<Download[]>([]);
/** Ids that have moved since Nagi started. */
const [recent, setRecent] = createSignal<ReadonlySet<string>>(new Set());
/** Something finished or failed that nobody has looked at yet. */
const [unseen, setUnseen] = createSignal(false);

export { downloads, setUnseen, unseen };

export const running = (d: Download) => d.state === "in_progress" || d.state === "paused";
export const shown = () => downloads().filter((d) => recent().has(d.id) || running(d));

/** What the button shows for a moment, so that nobody has to open it to know. */
export interface Flash {
  kind: "began" | "done";
  name: string;
}
const [flash, setFlash] = createSignal<Flash | null>(null);

export { flash };

/** How long each is seen. */
const BEGAN = 1400;
const DONE = 1600;
let fading: ReturnType<typeof setTimeout> | undefined;
/** A small file is there before its start has been seen, and waits for that. */
let next: Flash | null = null;

function show(what: Flash): void {
  clearTimeout(fading);
  next = null;
  setFlash(what);
  fading = setTimeout(
    () => {
      if (next) show(next);
      else setFlash(null);
    },
    what.kind === "began" ? BEGAN : DONE,
  );
}

function tell(d: Download, before?: Download["state"]): void {
  if (d.state === before) return;
  const done: Flash = { kind: "done", name: d.fileName };
  if (!before && running(d)) show({ kind: "began", name: d.fileName });
  else if (d.state !== "completed") {
    // What failed or was called off is not to be seen arriving.
    if (next?.name === d.fileName) next = null;
  } else if (flash()?.kind === "began") next = done;
  else show(done);
}

let revision = 0;

function upsert(next: Download): void {
  revision += 1;
  const known = downloads().find((d) => d.id === next.id);
  tell(next, known?.state);
  setDownloads((all) => (known ? all.map((d) => (d.id === next.id ? next : d)) : [next, ...all]));
  if (!recent().has(next.id)) setRecent((ids) => new Set(ids).add(next.id));
  if (next.state !== known?.state && (next.state === "completed" || next.state === "failed")) {
    setUnseen(true);
    if (next.state === "failed" && next.error) {
      showToast(`${next.fileName} was not saved. ${next.error}`, { error: true });
    }
  }
}

function drop(ids: string[]): void {
  revision += 1;
  setDownloads((all) => all.filter((d) => !ids.includes(d.id)));
}

export async function refreshDownloads(): Promise<void> {
  const before = revision;
  await attempt("Couldn't read your downloads", async () => {
    const list = (await call("downloads_list")) ?? [];
    if (revision === before) {
      setDownloads(list);
      return;
    }
    setDownloads((cur) => {
      const seen = new Set(cur.map((d) => d.id));
      return [...cur, ...list.filter((d) => !seen.has(d.id))];
    });
  });
}

/** Follows downloads for as long as the app is on screen. Returns how to stop. */
export function followDownloads(): () => void {
  const stops = [on("download:updated", upsert), on("downloads:removed", drop)];
  void refreshDownloads();
  return () => {
    for (const stop of stops) void stop.then((off) => off());
  };
}

const DOING = {
  download_pause: "pause",
  download_resume: "resume",
  download_cancel: "cancel",
  download_open: "open",
  download_show: "show",
} as const;

export function act(
  command:
    | "download_pause"
    | "download_resume"
    | "download_cancel"
    | "download_open"
    | "download_show",
  download: Download,
): void {
  // Short, since the message has one line, and the reason comes after it.
  void attempt(`Couldn't ${DOING[command]} the download`, () => call(command, { id: download.id }));
}

/** Takes finished downloads off the list. The files stay where they are. */
export function forget(list: Download[]): void {
  void attempt("Couldn't update the list", async () => {
    for (const download of list.filter((d) => !running(d))) {
      await call("download_remove", { id: download.id });
      drop([download.id]);
    }
  });
}

const UNITS = ["bytes", "kB", "MB", "GB", "TB"];

export function size(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const digits = unit > 0 && value < 10 ? 1 : 0;
  return `${value.toFixed(digits)} ${UNITS[unit]}`;
}

export function status(d: Download): string {
  const part =
    d.totalBytes === null
      ? size(d.bytesReceived)
      : `${size(d.bytesReceived)} of ${size(d.totalBytes)}`;
  switch (d.state) {
    case "in_progress":
      return part;
    case "paused":
      return `Paused, ${part}`;
    case "completed":
      return d.fileExists ? size(d.totalBytes ?? d.bytesReceived) : "Moved or deleted";
    case "cancelled":
      return "Cancelled";
    case "failed":
      return d.error ?? "Failed";
  }
}
