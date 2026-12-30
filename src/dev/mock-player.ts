import type { MediaAct, PlayingMedia } from "../lib/contracts";

/** What a made-up tab plays. `?play=video` or `?play=radio` picks another one. */
const kind = new URLSearchParams(location.search).get("play");
const now: PlayingMedia = {
  ...{ playing: true, at: 968, length: kind === "radio" ? null : 1671, workspaceId: "tide" },
  title: kind === "radio" ? "Night on the quay" : "How a harbour is dredged without closing it",
  artist: kind === "radio" ? "Harbour Radio" : "The Tide Desk",
  ...{ next: kind !== "radio", previous: false, floats: kind === "video", floating: false },
};
let since = Date.now();

export function song(act?: MediaAct, to?: number): PlayingMedia {
  if (now.playing) now.at += (Date.now() - since) / 1000;
  since = Date.now();
  if (act === "play" || act === "pause") now.playing = act === "play";
  if (act === "seek") now.at = to ?? 0;
  if (act === "float") now.floating = !now.floating;
  return { ...now };
}
