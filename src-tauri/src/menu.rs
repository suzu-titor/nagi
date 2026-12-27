//! The right click. WebView2 would draw its own menu, a white square whatever the theme, so
//! its items go to the interface, which draws them as Nagi's menu, and the one chosen goes
//! back through the event that asked. The interface never learns more than the items, what
//! was clicked and, for a page, a still of it to lay the menu over.

use crate::error::Result;
use serde::Serialize;
#[cfg(windows)]
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Webview};
#[cfg(windows)]
use tauri::{Emitter, Manager};

/// Most rows one menu hands over. WebView2's own lists are a fraction of this.
#[cfg_attr(not(windows), allow(dead_code))]
const MOST: u32 = 80;
#[cfg_attr(not(windows), allow(dead_code))]
const LONGEST: usize = 120;
/// Enough to search for or to quote. The page's own Copy takes all of it.
#[cfg_attr(not(windows), allow(dead_code))]
const SELECTION: usize = 20_000;
/// As many spelling suggestions as WebView2 has rows for.
#[cfg_attr(not(windows), allow(dead_code))]
const SUGGESTIONS: usize = 3;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(windows), allow(dead_code))]
struct Item {
    id: i32,
    /// WebView2's own name for it, the same in every language.
    name: String,
    label: String,
    shortcut: String,
    kind: &'static str,
    enabled: bool,
    checked: bool,
    children: Vec<Item>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(windows), allow(dead_code))]
struct Asked {
    /// The interface that draws the menu, where it is not the one that has the page.
    #[serde(skip)]
    ui: Option<String>,
    token: u64,
    /// The tab or app whose page was clicked. None for the interface itself.
    page: Option<String>,
    items: Vec<Item>,
    /// Where, in the webview's own pixels.
    x: i32,
    y: i32,
    editable: bool,
    selection: String,
    link: Option<String>,
    /// What the page looked like, since a menu cannot lie over the page itself.
    still: Option<String>,
}

/// A label as words: WebView2 marks the letter that picks a row with `&`.
#[cfg_attr(not(windows), allow(dead_code))]
fn words(label: &str) -> String {
    let mut out = String::with_capacity(label.len());
    let mut chars = label.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '&' {
            out.push(c);
        } else if chars.peek() == Some(&'&') {
            out.push('&');
            chars.next();
        }
    }
    out.chars().take(LONGEST).collect()
}

/// WebView2 lists its spelling suggestions without their words. This gives its rows the
/// words and drops any left blank, and says which words Nagi must type itself when chosen.
#[cfg_attr(not(windows), allow(dead_code))]
fn spell(items: &mut Vec<Item>, words: Vec<String>) -> Vec<(i32, String)> {
    let mut words = words.into_iter();
    let mut typed = Vec::new();
    items.retain_mut(|item| {
        if item.name != "spellcheck" || !item.label.is_empty() {
            return true;
        }
        let Some(word) = words.next() else {
            return false;
        };
        typed.push((item.id, word.clone()));
        item.label = word;
        true
    });
    typed
}

/// The choice made in the interface, or none. Runs on the window's own thread, where the
/// event waits.
#[tauri::command]
pub fn menu_done(token: u64, command: Option<i32>) -> Result<()> {
    #[cfg(windows)]
    native::finish(Some(token), command);
    #[cfg(not(windows))]
    let _ = (token, command);
    Ok(())
}

/// Lets go of a menu nothing can answer any more, such as when the interface is loaded again.
pub(crate) fn dismiss(app: &AppHandle) {
    let _ = app.run_on_main_thread(|| {
        #[cfg(windows)]
        native::finish(None, None);
    });
}

/// Takes the interface's right click. Its own menus are drawn by itself.
pub(crate) fn watch_interface(ui: &Webview) -> tauri::Result<()> {
    #[cfg(not(windows))]
    let _ = ui;
    #[cfg(windows)]
    {
        let (app, label) = (ui.app_handle().clone(), ui.label().to_owned());
        ui.with_webview(move |platform| unsafe {
            if let Ok(core) = platform.controller().CoreWebView2() {
                let _ = native::watch_interface(&core, app, label);
            }
        })?;
    }
    Ok(())
}

#[cfg(windows)]
pub(crate) use native::ask;

#[cfg(windows)]
mod native {
    use super::*;
    use crate::windowing::{ui_of, window_of};
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::cell::RefCell;
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
    use windows::Win32::{
        Foundation::{POINT, S_OK},
        Globalization::{
            GetUserPreferredUILanguages, ISpellCheckerFactory, SpellCheckerFactory,
            MUI_LANGUAGE_NAME,
        },
        System::Com::{
            CoCreateInstance, IStream, CLSCTX_INPROC_SERVER, STREAM_SEEK_END, STREAM_SEEK_SET,
        },
        UI::Shell::SHCreateMemStream,
    };
    use windows_core::{w, Interface, BOOL, HSTRING, PWSTR};

    static TOKENS: AtomicU64 = AtomicU64::new(1);

    struct Waiting {
        token: u64,
        args: ICoreWebView2ContextMenuRequestedEventArgs,
        deferral: ICoreWebView2Deferral,
        core: ICoreWebView2,
        /// Rows that are spelling suggestions, and what each one types.
        typed: Vec<(i32, String)>,
        /// The row that opens a link in a tab, and the page it is on.
        opens: Option<(i32, String)>,
    }

    thread_local! {
        /// The one right click that has not been answered. Only one menu is ever open.
        static WAITING: RefCell<Option<Waiting>> = const { RefCell::new(None) };
    }

    /// Answers the waiting click. A token keeps a late answer from another menu away.
    pub(super) fn finish(token: Option<u64>, command: Option<i32>) {
        let waiting = WAITING.with_borrow_mut(|waiting| {
            waiting.take_if(|held| token.is_none_or(|t| t == held.token))
        });
        let Some(waiting) = waiting else {
            return;
        };
        let word = command.and_then(|c| waiting.typed.iter().find(|(id, _)| *id == c));
        unsafe {
            if let (Some(command), None) = (command, word) {
                if let Some((_, page)) = waiting.opens.filter(|(id, _)| *id == command) {
                    crate::browser::links::note(&page, true);
                }
                let _ = waiting.args.SetSelectedCommandId(command);
            }
            let _ = waiting.deferral.Complete();
            // Typed as at the keyboard, over the word the right click selected.
            if let Some((_, word)) = word {
                let params = serde_json::json!({ "text": word }).to_string();
                let _ = waiting.core.CallDevToolsProtocolMethod(
                    w!("Input.insertText"),
                    &HSTRING::from(params),
                    None,
                );
            }
        }
    }

    /// The person's languages, in their order.
    unsafe fn languages() -> Vec<String> {
        let (mut count, mut length) = (0, 0);
        if GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, None, &mut length).is_err() {
            return Vec::new();
        }
        let mut list = vec![0u16; length as usize];
        let into = Some(PWSTR(list.as_mut_ptr()));
        if GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, into, &mut length).is_err() {
            return Vec::new();
        }
        String::from_utf16_lossy(&list)
            .split('\0')
            .filter(|name| !name.is_empty())
            .map(String::from)
            .collect()
    }

    /// What Windows' spell checker would write instead, which WebView2 asks too.
    unsafe fn suggestions(word: &str) -> Vec<String> {
        let factory: windows_core::Result<ISpellCheckerFactory> =
            CoCreateInstance(&SpellCheckerFactory, None, CLSCTX_INPROC_SERVER);
        let Ok(factory) = factory else {
            return Vec::new();
        };
        let word = HSTRING::from(word);
        for language in languages() {
            let language = HSTRING::from(language);
            if !factory.IsSupported(&language).is_ok_and(|b| b.as_bool()) {
                continue;
            }
            let Ok(list) = factory
                .CreateSpellChecker(&language)
                .and_then(|checker| checker.Suggest(&word))
            else {
                continue;
            };
            let mut out = Vec::new();
            let mut next = [PWSTR::null()];
            while out.len() < SUGGESTIONS && list.Next(&mut next, None) == S_OK {
                out.push(take_pwstr(next[0]));
            }
            if !out.is_empty() {
                return out;
            }
        }
        Vec::new()
    }

    pub(super) unsafe fn watch_interface(
        core: &ICoreWebView2,
        app: AppHandle,
        label: String,
    ) -> windows_core::Result<()> {
        core.cast::<ICoreWebView2_11>()?.add_ContextMenuRequested(
            &ContextMenuRequestedEventHandler::create(Box::new(move |sender, args| {
                if let (Some(sender), Some(args)) = (sender, args) {
                    ask_for(&app, Some(label.clone()), None, &sender, &args)?;
                }
                Ok(())
            })),
            &mut 0,
        )
    }

    unsafe fn text(read: impl FnOnce(*mut PWSTR) -> windows_core::Result<()>) -> String {
        let mut raw = PWSTR::null();
        if read(&mut raw).is_err() {
            return String::new();
        }
        take_pwstr(raw)
    }

    unsafe fn flag(read: impl FnOnce(*mut BOOL) -> windows_core::Result<()>) -> bool {
        let mut value = BOOL::default();
        read(&mut value).is_ok() && value.as_bool()
    }

    unsafe fn items(list: &ICoreWebView2ContextMenuItemCollection, depth: u8) -> Vec<Item> {
        let mut count = 0;
        if list.Count(&mut count).is_err() {
            return Vec::new();
        }
        let mut out = Vec::new();
        for index in 0..count.min(MOST) {
            let Ok(item) = list.GetValueAtIndex(index) else {
                continue;
            };
            let mut id = 0;
            let _ = item.CommandId(&mut id);
            let mut kind = COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND;
            let _ = item.Kind(&mut kind);
            // Only a submenu may be asked: any other row answers with a null list, which
            // ends the process when it is let go.
            let children = if kind == COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SUBMENU && depth < 4 {
                item.Children()
                    .map(|list| items(&list, depth + 1))
                    .unwrap_or_default()
            } else {
                Vec::new()
            };
            out.push(Item {
                id,
                name: text(|p| item.Name(p)),
                label: words(&text(|p| item.Label(p))),
                shortcut: text(|p| item.ShortcutKeyDescription(p)),
                kind: match kind {
                    COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR => "separator",
                    COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SUBMENU => "submenu",
                    COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_CHECK_BOX => "checkbox",
                    COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_RADIO => "radio",
                    _ => "command",
                },
                enabled: flag(|p| item.IsEnabled(p)),
                checked: flag(|p| item.IsChecked(p)),
                children,
            });
        }
        out
    }

    /// Holds a right click back and asks the interface to draw its menu. `page` is the tab
    /// or app that was clicked, and `sender` its webview.
    pub(crate) unsafe fn ask(
        app: &AppHandle,
        page: String,
        sender: &ICoreWebView2,
        args: &ICoreWebView2ContextMenuRequestedEventArgs,
    ) -> windows_core::Result<()> {
        ask_for(app, None, Some(page), sender, args)
    }

    unsafe fn ask_for(
        app: &AppHandle,
        ui: Option<String>,
        page: Option<String>,
        sender: &ICoreWebView2,
        args: &ICoreWebView2ContextMenuRequestedEventArgs,
    ) -> windows_core::Result<()> {
        // Handled first: whatever fails after this, WebView2 draws nothing of its own.
        args.SetHandled(true)?;
        finish(None, None);
        let target = args.ContextMenuTarget()?;
        let mut at = POINT::default();
        args.Location(&mut at)?;
        let selection = if flag(|p| target.HasSelection(p)) {
            text(|p| target.SelectionText(p))
                .chars()
                .take(SELECTION)
                .collect()
        } else {
            String::new()
        };
        let link = flag(|p| target.HasLinkUri(p)).then(|| {
            text(|p| target.LinkUri(p))
                .chars()
                .take(SELECTION)
                .collect()
        });
        let token = TOKENS.fetch_add(1, Ordering::Relaxed);
        let mut list = items(&args.MenuItems()?, 0);
        let typed = if list.iter().any(|item| item.name == "spellcheck") {
            spell(&mut list, suggestions(selection.trim()))
        } else {
            Vec::new()
        };
        let opens = page.clone().and_then(|page| {
            let row = list
                .iter()
                .find(|item| item.name == "openLinkInNewWindow")?;
            Some((row.id, page))
        });
        let mut asked = Asked {
            ui,
            token,
            page,
            items: list,
            x: at.x,
            y: at.y,
            editable: flag(|p| target.IsEditable(p)),
            selection,
            link,
            still: None,
        };
        let deferral = args.GetDeferral()?;
        WAITING.set(Some(Waiting {
            token,
            args: args.clone(),
            deferral,
            core: sender.clone(),
            typed,
            opens,
        }));

        if asked.page.is_none() {
            tell(app, asked);
            return Ok(());
        }
        // A still of the page first, so the menu and the page change places at once.
        let Some(stream) = SHCreateMemStream(None) else {
            tell(app, asked);
            return Ok(());
        };
        let (app_cb, output) = (app.clone(), stream.clone());
        let expected = asked.token;
        let fallback = asked.clone();
        if sender
            .CapturePreview(
                COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
                &stream,
                &CapturePreviewCompletedHandler::create(Box::new(move |status| {
                    let still_current = WAITING.with_borrow(|waiting| {
                        waiting.as_ref().is_some_and(|w| w.token == expected)
                    });
                    if !still_current {
                        return Ok(());
                    }
                    if status.is_ok() {
                        asked.still = picture(&output);
                    }
                    tell(&app_cb, asked);
                    Ok(())
                })),
            )
            .is_err()
        {
            tell(app, fallback);
        }
        Ok(())
    }

    unsafe fn picture(stream: &IStream) -> Option<String> {
        let mut size = 0;
        stream.Seek(0, STREAM_SEEK_END, Some(&mut size)).ok()?;
        if !(1..=32 * 1024 * 1024).contains(&size) {
            return None;
        }
        stream.Seek(0, STREAM_SEEK_SET, None).ok()?;
        let mut bytes = vec![0u8; size as usize];
        let mut read = 0;
        stream
            .Read(bytes.as_mut_ptr().cast(), size as u32, Some(&mut read))
            .ok()
            .ok()?;
        (u64::from(read) == size)
            .then(|| format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)))
    }

    fn tell(app: &AppHandle, asked: Asked) {
        let token = asked.token;
        let page = asked.page.as_deref().unwrap_or_default();
        let ui = asked.ui.clone();
        let ui = ui.unwrap_or_else(|| ui_of(&window_of(app, page)));
        if app.emit_to(ui.as_str(), "menu:open", asked).is_err() {
            finish(Some(token), None);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{spell, Item};

    fn item(id: i32, name: &str, label: &str) -> Item {
        Item {
            id,
            name: name.into(),
            label: label.into(),
            shortcut: String::new(),
            kind: "command",
            enabled: true,
            checked: false,
            children: Vec::new(),
        }
    }

    #[test]
    fn spelling_rows_take_their_words_and_blank_ones_go() {
        let mut items = vec![
            item(1, "spellcheck", ""),
            item(2, "spellcheck", ""),
            item(3, "spellcheck", ""),
            item(4, "cut", "Cut"),
        ];
        let typed = spell(&mut items, vec!["receive".into(), "relieve".into()]);
        assert_eq!(typed, [(1, "receive".into()), (2, "relieve".into())]);
        let labels: Vec<&str> = items.iter().map(|i| i.label.as_str()).collect();
        assert_eq!(labels, ["receive", "relieve", "Cut"]);
    }

    #[test]
    fn labels_are_words_without_their_access_keys() {
        assert_eq!(super::words("&Back"), "Back");
        assert_eq!(super::words("Save && &close"), "Save & close");
        assert_eq!(super::words(&"x".repeat(500)).len(), super::LONGEST);
    }
}
