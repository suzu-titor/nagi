//! Mist on Chromium: what a page may load, and the scripts that hide what is left of its ads.
//! `request` runs on the network's thread, which every request waits for. The rest is told
//! about a page or a frame before it goes anywhere.
use super::{tally, Decision, Shield};
use crate::cef::{frames, view};
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tauri_runtime_cef::{
    cef::{Browser, ImplBrowser},
    PageAnswer, PageRequest,
};

const GROUP: &str = "mist";
const TELL_EVERY: Duration = Duration::from_millis(80);
/// A page can go on making frames, and each script stays until the page goes.
const MOST_FRAMES: usize = 64;

#[derive(Default)]
struct Page {
    browser: Option<Browser>,
    /// The sites of the frames that have their scripts already.
    frames: HashSet<String>,
}

thread_local! {
    static PAGES: RefCell<HashMap<String, Page>> = RefCell::new(HashMap::new());
}

/// Whether Mist works on the page at this address.
fn works_on(shield: &Shield, url: &str) -> bool {
    shield.on()
        && crate::site::normalize_origin(url).map_or(true, |origin| {
            origin.is_empty() || shield.site_blocked(&origin)
        })
}

/// The page itself goes to this address.
pub(crate) fn before_page(app: &AppHandle, id: &str, browser: &Browser, url: &str) {
    let Some(shield) = app.try_state::<Shield>() else {
        return;
    };
    shield.note_page(id, url);
    PAGES.with_borrow_mut(|all| {
        let page = all.entry(id.to_owned()).or_default();
        page.browser = Some(browser.clone());
        page.frames.clear();
    });
    frames::clear(browser, GROUP);
    if works_on(&shield, url) {
        for script in shield.engine().page_scripts(url) {
            frames::add(browser, GROUP, script);
        }
    }
}

/// A frame of another site, such as a video in an article, has rules of its own.
pub(crate) fn before_frame(app: &AppHandle, id: &str, browser: &Browser, url: &str) {
    let Some(shield) = app.try_state::<Shield>() else {
        return;
    };
    let page = shield.page_url(id);
    if !works_on(&shield, &page) {
        return;
    }
    let host = |url: &str| {
        let url = url::Url::parse(url).ok()?;
        url.host_str().map(str::to_owned)
    };
    let Some(frame) = host(url).filter(|frame| Some(frame) != host(&page).as_ref()) else {
        return;
    };
    let new = PAGES.with_borrow_mut(|all| {
        all.get_mut(id)
            .is_some_and(|page| page.frames.len() < MOST_FRAMES && page.frames.insert(frame))
    });
    if new {
        for script in shield.engine().frame_scripts(url) {
            frames::add(browser, GROUP, script);
        }
    }
}

pub(crate) fn closed(browser: &Browser) {
    let gone = PAGES.with_borrow_mut(|all| {
        let this = browser.identifier();
        let of = |page: &Page| {
            page.browser
                .as_ref()
                .is_some_and(|b| b.identifier() == this)
        };
        all.extract_if(|_, page| of(page)).collect::<Vec<_>>()
    });
    drop(gone);
}

/// What the filter lists call Chromium's kinds of request. None for the page itself, and for
/// the head start that its service worker gets.
fn kind_of(kind: i32) -> Option<&'static str> {
    Some(match kind {
        0 | 19 => return None,
        1 | 20 => "subdocument",
        2 => "stylesheet",
        3 | 9 | 10 | 15 => "script",
        4 | 12 => "image",
        5 => "font",
        7 | 17 => "object",
        8 => "media",
        13 => "xmlhttprequest",
        14 => "ping",
        16 => "csp",
        _ => "other",
    })
}

/// Something harmless of the kind that was asked for, since an error can stop a page's scripts.
fn empty_for(kind: &str) -> PageAnswer {
    let (mime, bytes): (&str, &[u8]) = match kind {
        "script" => ("application/javascript", b";"),
        "stylesheet" => ("text/css", b""),
        "image" => (
            "image/gif",
            b"GIF89a\x01\x00\x01\x00\x80\x00\x00\xff\xff\xff\x00\x00\x00!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;",
        ),
        "subdocument" => ("text/html", b"<!doctype html><title></title>"),
        "font" => ("font/woff2", b""),
        "media" => ("application/octet-stream", b""),
        _ => ("text/plain", b""),
    };
    PageAnswer::Body {
        mime: mime.into(),
        bytes: bytes.to_vec(),
    }
}

/// Takes the empty box of a stopped frame off the page.
fn take_away(app: &AppHandle, id: &str, url: &str) {
    let Ok(url) = serde_json::to_string(url) else {
        return;
    };
    let id = id.to_owned();
    let _ = app.run_on_main_thread(move || {
        let page = PAGES.with_borrow(|all| all.get(&id).and_then(|page| page.browser.clone()));
        if let Some(browser) = page {
            let js = format!(
                "((u) => {{ for (const f of document.querySelectorAll(\"iframe\")) \
                 if (f.src === u) f.style.setProperty(\"display\", \"none\", \"important\"); \
                 }})({url})"
            );
            view::script(&browser, &js);
        }
    });
}

/// Counts a stopped request and lets the interface know, a few times a second at most. The last
/// number always arrives. The same as in `shield/webview.rs`.
fn stopped(app: &AppHandle, shield: &Shield, id: &str, url: &str, page_url: &str) {
    let tracker = tally::tracker_of(url, page_url);
    let first = shield.note_block(id, &tracker) == 1;
    if shield.tally.add(&tracker) {
        tally::write_later(app);
    }
    if first {
        crate::windowing::tell(app, "shield:page", shield.page(id));
    } else if shield.tell(id) {
        let (app, id) = (app.clone(), id.to_owned());
        std::thread::spawn(move || {
            std::thread::sleep(TELL_EVERY);
            let shield = app.state::<Shield>();
            shield.told(&id);
            crate::windowing::tell(&app, "shield:page", shield.page(&id));
        });
    }
}

/// What becomes of something a page asks for.
pub(crate) fn request(app: &AppHandle, id: &str, asked: &PageRequest) -> PageAnswer {
    let Some(shield) = app.try_state::<Shield>() else {
        return PageAnswer::Load;
    };
    let Some(kind) = kind_of(asked.kind) else {
        return PageAnswer::Load;
    };
    if !shield.on() || !(asked.url.starts_with("http") || asked.url.starts_with("ws")) {
        return PageAnswer::Load;
    }
    let noted = shield.page_url(id);
    let page = if noted.is_empty() {
        &asked.page
    } else {
        &noted
    };
    let origin = crate::site::normalize_origin(page).unwrap_or_default();
    if !origin.is_empty() && !shield.site_blocked(&origin) {
        return PageAnswer::Load;
    }
    let engine = shield.engine();
    let answer = match engine.decide(&asked.url, page, kind, &asked.method, false) {
        Decision::Allow => return PageAnswer::Load,
        Decision::Rewrite { url } => {
            let web = url.starts_with("https://") || url.starts_with("http://");
            return if web {
                PageAnswer::Instead(url)
            } else {
                PageAnswer::Load
            };
        }
        Decision::Block => {
            if kind == "subdocument" {
                take_away(app, id, &asked.url);
            }
            empty_for(kind)
        }
        Decision::Redirect { body, mime } => PageAnswer::Body { mime, bytes: body },
    };
    // Telling the interface can take a moment, and this is the network's own thread.
    let (app, id) = (app.clone(), id.to_owned());
    let (url, page) = (asked.url.clone(), page.clone());
    tauri::async_runtime::spawn(async move {
        stopped(&app, &app.state::<Shield>(), &id, &url, &page);
    });
    answer
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_itself_always_loads_and_a_stopped_part_gets_something_harmless() {
        assert_eq!(kind_of(0), None);
        assert_eq!(kind_of(19), None);
        assert_eq!(kind_of(1), Some("subdocument"));
        assert_eq!(kind_of(99), Some("other"));
        let PageAnswer::Body { mime, bytes } = empty_for("script") else {
            panic!("a script must be answered");
        };
        assert_eq!(
            (mime.as_str(), bytes.as_slice()),
            ("application/javascript", &b";"[..])
        );
    }
}
