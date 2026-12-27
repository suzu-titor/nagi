# Privacy

Nagi has no account, no server of its own, no analytics and no crash reports. The people who
make it do not learn that you use it, or what you do with it.

Your projects, notes, conversations, bookmarks, history and settings are kept in your Windows
profile, in `%LOCALAPPDATA%\app.nagi.desktop`, and are not encrypted. The uninstaller keeps that
folder unless you tick the box for deleting it. You can also delete it yourself.

Mist, which stops ads and trackers, counts what it stopped for its report. It keeps the day, the
tracker and a number for thirty days, never the page it happened on. Clearing history clears
the counts of the same days.

An incognito window adds nothing to that folder that outlasts it. While one is open, WebView2 may
use a folder of its own for these pages. Nagi deletes it when the last incognito window closes, or
at the next start if Nagi was stopped before that. No history, page icon, site zoom or download is
noted, and Mist does not count what it stops there. Files you download and bookmarks you make
stay. Sites, your network and whoever runs this computer can still see your visits.

## What Nagi asks the internet for by itself

| What                              | Who is asked                                                                                                                                        | When                                    | How to stop it                                       |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ---------------------------------------------------- |
| Whether a newer version is out    | GitHub                                                                                                                                              | Once a day                              | **Settings**, **General**, **Look for new versions** |
| Filter lists for Mist             | easylist.to, easylist-downloads.adblockplus.org (only lists for the languages you set in Windows), ublockorigin.github.io, pgl.yoyo.org, github.com | At most once a day                      | Turn Mist off in **Settings**                        |
| The weather                       | Open-Meteo                                                                                                                                          | Only if you choose a place              | Remove the place                                     |
| Your calendars                    | Google, or whoever keeps the calendar you connected                                                                                                 | When a new tab page is open             | Remove it in the calendar's settings                 |
| The speech model for dictation    | Hugging Face                                                                                                                                        | Once, after you say yes                 | Do not download it                                   |
| Your password manager's extension | Google's Chrome Web Store                                                                                                                           | Only if you choose one, then once a day | Choose another way to keep passwords                 |

Whoever is asked sees your internet address, as with any website. None of these requests carry
your name, the pages you open or anything from your work.

## What goes out because you ask for it

- **Websites** you open get what any browser sends them, and may store cookies.
- **Dangerous site and download checks** are off by default. If you turn on **Warn about
  dangerous sites and downloads** in **Settings**, **Privacy and security**, **Dangerous sites**
  (takes effect after a restart), WebView2 sends addresses you open and files you download to
  Microsoft SmartScreen to check for known phishing and malware.
- **Searches** go to the search engine you chose. Suggestions as you type come from your own
  history and are not sent.
- **Questions and tasks for an assistant** go to the maker of the assistant you use, under your
  own account with them: Anthropic for Claude Code, xAI for Grok, OpenAI for Codex,
  Google for Gemini. You see what goes along before it is sent. A Build conversation gets its
  title from the same assistant, after the first reply. Their own privacy policies apply.
- **Dictation** sends nothing. Your speech becomes text on your computer, and the sound is not
  saved.
- **A calendar you connect** is read, never changed. Nagi asks for it with the private address its
  maker gives you, and keeps that address and the events on this computer, sealed by Windows for
  your account. Adding an event opens the maker's own page.
- **A password manager's extension** talks to its own maker, as it does in other browsers.

## What Windows adds

Nagi shows pages with Microsoft Edge WebView2, a part of Windows 11. Microsoft may collect
diagnostic data about WebView2 according to your Windows settings. See
[Microsoft's notes](https://learn.microsoft.com/microsoft-edge/webview2/concepts/data-privacy).

## Coming from another browser or T3 Code

If you ask Nagi to bring your bookmarks and history over, it reads them on your computer and
sends them nowhere. It does not read saved passwords, cookies or open tabs.

If you bring threads over from T3 Code, Nagi reads its list of threads and copies the messages
of those you choose. It does not read T3 Code's logins or keys. An agent only gets a message
from such a thread when you write in it, as in any other conversation.

Something unclear or wrong here? [Open an issue](https://github.com/suzu-titor/nagi/issues).
[The security notes](docs/SECURITY.md) have the details.
