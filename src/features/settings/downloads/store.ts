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

let revision = 0;

function upsert(next: Download): void {
  revision += 1;
  const known = downloads().find((d) => d.id === next.id);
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

export function act(
  command:
    | "download_pause"
    | "download_resume"
    | "download_cancel"
    | "download_open"
    | "download_show",
  download: Download,
): void {
  void attempt(`Couldn't do that with ${download.fileName}`, () =>
    call(command, { id: download.id }),
  );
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
