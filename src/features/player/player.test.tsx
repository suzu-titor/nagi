// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setTabs } from "../../lib/app-state";
import type { PlayingMedia, Tab, TabRuntime } from "../../lib/contracts";
import { comesOnScreen } from "../browser/on-screen";
import type { ShellActions } from "../shell/types";
import { Player } from "./Player";
import { PlayingButton } from "./PlayingButton";
import { attachPlayer, clock, dismiss, now, placeOf, refresh } from "./state";

const core = vi.hoisted(() => ({
  heard: undefined as ((page: unknown) => void) | undefined,
  busy: false,
  calls: [] as [string, Record<string, unknown>][],
  plays: {} as Record<string, unknown>,
}));
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<object>()),
  on: async (_: string, work: (page: unknown) => void) => {
    core.heard = work;
    return () => {};
  },
  call: async (command: string, args: Record<string, unknown>) => {
    core.calls.push([command, args]);
    if (command === "tab_media" && core.busy) throw new Error("busy");
    if (command === "tab_media") return core.plays[args.id as string] ?? null;
    if (command !== "tab_media_act") return true;
    const media = core.plays[args.id as string] as PlayingMedia;
    if (args.act === "pause") media.playing = false;
    return { ...media };
  },
}));

const song = (title: string): PlayingMedia => ({
  ...{ playing: true, at: 60, length: 200, title, artist: "The Tides", workspaceId: "w" },
  ...{ next: true, previous: false, floats: false, floating: false },
});
const page = (id: string, audible: boolean): TabRuntime => ({
  ...{ id, url: `https://${id}.example/`, title: `Tab ${id}`, favicon: null, loading: false },
  ...{ canGoBack: false, canGoForward: false, live: true, audible, zoom: 1, error: null },
});
const tell = (id: string, audible: boolean) => core.heard?.(page(id, audible));
const go = vi.fn();
const card = () => screen.queryByRole("region", { name: "Now playing" });

beforeEach(async () => {
  core.calls = [];
  core.plays = { radio: song("Harbour song") };
  setTabs([
    { id: "radio", url: "https://radio.example/", title: "Radio", volume: 40 } as unknown as Tab,
  ]);
  await attachPlayer();
  render(() => <Player actions={{} as ShellActions} onSelectTab={go} />);
});
afterEach(async () => {
  await dismiss();
  for (const id of ["radio", "ping"]) tell(id, false);
  cleanup();
});

it("shows what a tab plays, and goes there", async () => {
  expect(card()).toBeNull();
  tell("radio", true);
  fireEvent.click(await screen.findByRole("button", { name: /Harbour song/ }));
  await waitFor(() => expect(go).toHaveBeenCalledWith("radio"));
  expect(screen.getByRole("slider", { name: "Position" }).getAttribute("aria-valuetext")).toBe(
    "1:00 of 3:20",
  );
  expect(screen.getByRole("button", { name: "Previous" })).toHaveProperty("disabled", true);
  expect(screen.getByRole("button", { name: "Next" })).toHaveProperty("disabled", false);
});

it("says nothing about a page that only pings", async () => {
  tell("ping", true);
  await waitFor(() => expect(core.calls.some(([name]) => name === "tab_media")).toBe(true));
  tell("ping", false);
  expect(card()).toBeNull();
});

it("stays while its page is too busy to answer, and goes once nothing plays", async () => {
  tell("radio", true);
  await screen.findByText("Harbour song");
  core.busy = true;
  await refresh();
  expect(card()).not.toBeNull();
  core.busy = false;
  core.plays = {};
  await refresh();
  await waitFor(() => expect(card()).toBeNull());
});

it("keeps away while the page itself is on screen", async () => {
  const gone = comesOnScreen("radio");
  tell("radio", true);
  await waitFor(() => expect(now()).not.toBeNull());
  expect(card()).toBeNull();
  gone();
  expect(await screen.findByRole("region", { name: "Now playing" })).toBeTruthy();
});

it("pauses at once, and seeks to where the bar is let go", async () => {
  tell("radio", true);
  fireEvent.click(await screen.findByRole("button", { name: "Pause" }));
  expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
  const bar = screen.getByRole("slider", { name: "Position" });
  fireEvent.input(bar, { target: { value: "120" } });
  fireEvent.change(bar, { target: { value: "120" } });
  await waitFor(() =>
    expect(core.calls).toContainEqual(["tab_media_act", { id: "radio", act: "seek", to: 120 }]),
  );
});

it("stops and goes with its cross, and comes back when the tab plays again", async () => {
  tell("radio", true);
  fireEvent.click(await screen.findByRole("button", { name: "Stop playing" }));
  await waitFor(() => expect(card()).toBeNull());
  expect(core.calls).toContainEqual(["tab_media_act", { id: "radio", act: "pause" }]);
  tell("radio", false);
  core.plays.radio = song("Second song");
  tell("radio", true);
  expect(await screen.findByText("Second song")).toBeTruthy();
});

it("mutes the tab and gives it its volume back", async () => {
  tell("radio", true);
  fireEvent.click(await screen.findByRole("button", { name: "Mute" }));
  fireEvent.click(await screen.findByRole("button", { name: "Unmute" }));
  const sent = core.calls.filter(([name]) => name === "tab_set_sound").map(([, args]) => args);
  expect(sent).toEqual([
    { id: "radio", muted: true, volume: 40 },
    { id: "radio", muted: false, volume: 40 },
  ]);
});

it("counts on by itself, but never past the end", () => {
  const playing = { page: page("radio", true), media: song("x"), heardAt: 1000 };
  expect(placeOf(playing, 5000)).toBe(64);
  expect(placeOf(playing, 900_000)).toBe(200);
  expect(placeOf({ ...playing, media: { ...playing.media, playing: false } }, 5000)).toBe(60);
  expect([clock(7.9), clock(247), clock(3729)]).toEqual(["0:07", "4:07", "1:02:09"]);
});

it("returns to the other playing tab when the latest one closes", async () => {
  tell("radio", true);
  await screen.findByText("Harbour song");
  core.plays.ping = song("Second song");
  tell("ping", true);
  await screen.findByText("Second song");
  core.heard?.({ ...page("ping", false), live: false });
  await screen.findByText("Harbour song");
});

it("ignores a reply from a tab that has closed", async () => {
  let reply!: (media: PlayingMedia) => void;
  core.plays.radio = new Promise<PlayingMedia>((resolve) => {
    reply = resolve;
  });
  tell("radio", true);
  await waitFor(() => expect(core.calls.some(([name]) => name === "tab_media")).toBe(true));
  core.heard?.({ ...page("radio", false), live: false });
  reply(song("Too late"));
  await new Promise((done) => setTimeout(done, 10));
  expect(now()).toBeNull();
});

it("is a button over Build, whose card never opens by itself", async () => {
  cleanup();
  render(() => <PlayingButton actions={{} as ShellActions} onSelectTab={go} />);
  tell("radio", true);
  const button = () => screen.findByRole("button", { name: "Now playing: Harbour song" });
  fireEvent.click(await button());
  fireEvent.click(await screen.findByRole("button", { name: "Stop playing" }));
  await waitFor(() => expect(card()).toBeNull());
  tell("radio", false);
  core.plays.radio = song("Harbour song");
  tell("radio", true);
  await button();
  expect(card()).toBeNull();
});
