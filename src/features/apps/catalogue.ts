/** The services Nagi offers by name. Anything else is added by its address. */
export interface KnownApp {
  key: string;
  title: string;
  url: string;
  /** Said in the list and nowhere else, and only what was seen when the service was opened. */
  note?: string;
  /** The panel width it is laid out for, where that is more than the usual one. */
  width?: number;
}

export const CATALOGUE: readonly KnownApp[] = [
  { key: "discord", title: "Discord", url: "https://discord.com/app" },
  {
    key: "whatsapp",
    title: "WhatsApp",
    url: "https://web.whatsapp.com/",
    note: "Needs a wide panel",
    width: 640,
  },
  { key: "telegram", title: "Telegram", url: "https://web.telegram.org/" },
  {
    key: "spotify",
    title: "Spotify",
    url: "https://open.spotify.com/",
    note: "Made for a wide window. Try it in its own.",
    width: 860,
  },
  { key: "youtubemusic", title: "YouTube Music", url: "https://music.youtube.com/" },
  { key: "github", title: "GitHub", url: "https://github.com/" },
  { key: "gmail", title: "Gmail", url: "https://mail.google.com/" },
  { key: "chatgpt", title: "ChatGPT", url: "https://chatgpt.com/" },
  { key: "claude", title: "Claude", url: "https://claude.ai/" },
  { key: "gemini", title: "Gemini", url: "https://gemini.google.com/" },
  { key: "grok", title: "Grok", url: "https://grok.com/" },
];

export const knownApp = (key: string | null): KnownApp | undefined =>
  CATALOGUE.find((app) => app.key === key);
