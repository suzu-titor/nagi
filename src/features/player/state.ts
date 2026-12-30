/**
 * What plays in a tab that is not on screen, for the card at the foot of the sidebar. The core
 * says which pages make a sound; what it is, and where it has got to, is asked of the page.
 */
import { createRoot, createSignal } from "solid-js";
import { setTabs, tabs } from "../../lib/app-state";
import type { MediaAct, PlayingMedia, TabRuntime } from "../../lib/contracts";
import { call, on } from "../../lib/ipc";

type Page = Pick<TabRuntime, "id" | "url" | "title" | "favicon">;
export interface Playing {
  page: Page;
  media: PlayingMedia;
  /** When the page said so, since a song goes on between two questions. */
  heardAt: number;
}

const { now, setNow } = createRoot(() => {
  const [now, setNow] = createSignal<Playing | null>(null);
  return { now, setNow };
});

export { now };

/** The pages that make a sound, the latest last. */
const audible = new Map<string, Page>();
/** A page has often begun to sound before it knows how long it will. */
const AGAIN = [0, 600, 1500, 4000];

/** Undefined where the page did not answer, which is not the same as playing nothing. */
const ask = (id: string) => call("tab_media", { id }).catch(() => undefined);
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

function take(page: Page, media: PlayingMedia): void {
  setNow({ page, media, heardAt: Date.now() });
}

/** A page began to sound. It takes the card once it turns out to play something. */
async function began(id: string): Promise<void> {
  for (const ms of AGAIN) {
    await wait(ms);
    const page = audible.get(id);
    if (!page) return;
    const media = await ask(id);
    const current = audible.get(id);
    if (!current) return;
    if (media?.playing) return take(current, media);
  }
}

/** Asks the page on the card again. One that has nothing any more leaves it to another. */
export async function refresh(): Promise<void> {
  const before = now();
  if (!before) return;
  const media = await ask(before.page.id);
  if (media === undefined) return;
  const after = now();
  if (seeking !== null) return;
  // Something else was put there, or a button was pressed, while the page was asked.
  if (!after || after.page.id !== before.page.id || after.heardAt !== before.heardAt) return;
  if (media) return take(after.page, media);
  replaceCard(before.page.id);
}

/** Its tab is closed. A page that was paused would say so to nobody. */
export function silenced(id: string): void {
  audible.delete(id);
  if (now()?.page.id === id) replaceCard(id);
}

function replaceCard(previous: string): void {
  setNow(null);
  const other = [...audible.keys()].findLast((id) => id !== previous);
  if (other) void began(other);
}

export async function press(act: Exclude<MediaAct, "seek">): Promise<void> {
  const before = now();
  if (!before) return;
  const { page, media } = before;
  // What was pressed is seen at once, and the page has the last word.
  if (act === "play" || act === "pause")
    take(page, { ...media, at: placeOf(before), playing: act === "play" });
  const said = await call("tab_media_act", { id: page.id, act }).catch(() => null);
  if (said && now()?.page.id === page.id) take(now()?.page ?? page, said);
}

/** Where it is on its way to. One at a time, or an older place could arrive last. */
let seeking: number | null = null;
export async function seek(to: number): Promise<void> {
  const id = now()?.page.id;
  if (!id) return;
  const arrive = (media: PlayingMedia) => {
    const card = now();
    if (card?.page.id === id) take(card.page, media);
  };
  arrive({ ...(now() as Playing).media, at: to });
  const busy = seeking !== null;
  seeking = to;
  if (busy) return;
  for (let sent: number | null = null; seeking !== sent; ) {
    sent = seeking;
    const args = { id, act: "seek", to: sent ?? 0 } as const;
    const said = await call("tab_media_act", args).catch(() => null);
    if (said && seeking === sent) arrive(said);
  }
  seeking = null;
}

/** Stops it, and puts the card away until the tab plays again. */
export async function dismiss(): Promise<void> {
  const page = now()?.page;
  if (!page) return;
  setNow(null);
  await call("tab_media_act", { id: page.id, act: "pause" }).catch(() => null);
}

/** Where it has got to by this time. */
export function placeOf(playing: Playing, time = Date.now()): number {
  const { at, length } = playing.media;
  const gone = playing.media.playing ? Math.max(0, time - playing.heardAt) / 1000 : 0;
  return Math.min(at + gone, length ?? Number.POSITIVE_INFINITY);
}

/** "4:07", or "1:02:09" from an hour on. */
export function clock(seconds: number): string {
  const all = Math.max(0, Math.floor(seconds));
  const [h, m, s] = [Math.floor(all / 3600), Math.floor(all / 60) % 60, all % 60];
  const two = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** Mutes the tab, or lets it be heard. Its row in the list says so too. */
export async function setMuted(muted: boolean): Promise<void> {
  const id = now()?.page.id;
  const tab = tabs.find((t) => t.id === id);
  if (!id || !tab) return;
  const volume = tab.volume || 100;
  setTabs((t) => t.id === id, { muted, volume });
  await call("tab_set_sound", { id, muted, volume }).catch(() => null);
}

function heard(page: TabRuntime): void {
  const { id, url, title, favicon } = page;
  const about = { id, url, title, favicon };
  const was = audible.has(id);
  if (page.audible && page.live) audible.set(id, about);
  else audible.delete(id);
  const card = now();
  if (card?.page.id === id) {
    if (!page.live) return void replaceCard(id);
    setNow({ ...card, page: about });
    if (was !== page.audible) void refresh();
  } else if (page.audible && !was) void began(id);
}

export const attachPlayer = () => on("browser:tab", heard);
