//! How loud one tab is. Muting is WebView2's own. Everything between is done in the page by
//! `volume.js`, which is only put there once somebody has turned a tab down.
use super::*;
use std::cell::RefCell;
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows_core::{Interface, HSTRING, PCWSTR};

const VOLUME_JS: &str = include_str!("volume.js");

#[derive(Default)]
struct Sound {
    instance: u64,
    /// The frames inside the page, however deep, which each need telling.
    frames: Vec<ICoreWebView2Frame>,
    /// What runs in new documents, and which setting it is from.
    script: Option<String>,
    turn: u64,
    /// The tab has been turned down, so its pages may hold the script.
    touched: bool,
}
// WebView2 COM objects stay on the main STA thread.
thread_local! {
    static SOUNDS: RefCell<HashMap<String, Sound>> = RefCell::new(HashMap::new());
}
fn with<T>(id: &str, instance: u64, work: impl FnOnce(&mut Sound) -> T) -> Option<T> {
    SOUNDS.with(|all| {
        all.borrow_mut()
            .get_mut(id)
            .filter(|s| s.instance == instance)
            .map(work)
    })
}

/// The script for a volume, for a document that is `early`: it has made no sound yet.
fn script(volume: i64, early: bool) -> String {
    let level = volume.clamp(0, 100) as f64 / 100.;
    let script = VOLUME_JS.trim_end().trim_end_matches(';');
    format!("({script})({level},{early})")
}

unsafe fn watch_frame(frame: ICoreWebView2Frame, id: &str, instance: u64) {
    let mut token = 0;
    let (tab, gone) = (id.to_owned(), frame.clone());
    let _ = frame.add_Destroyed(
        &FrameDestroyedEventHandler::create(Box::new(move |_, _| {
            with(&tab, instance, |s| s.frames.retain(|f| *f != gone));
            Ok(())
        })),
        &mut token,
    );
    if let Ok(inner) = frame.cast::<ICoreWebView2Frame7>() {
        let tab = id.to_owned();
        let _ = inner.add_FrameCreated(
            &FrameChildFrameCreatedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    watch_frame(args.Frame()?, &tab, instance);
                }
                Ok(())
            })),
            &mut token,
        );
    }
    with(id, instance, |s| s.frames.push(frame));
}

/// Gives a new page the sound its tab was left with. Before it goes anywhere.
pub(super) unsafe fn prepare(
    core: &ICoreWebView2,
    id: &str,
    instance: u64,
    volume: i64,
    muted: bool,
) -> windows_core::Result<()> {
    SOUNDS.with(|all| {
        let sound = Sound {
            instance,
            ..Sound::default()
        };
        all.borrow_mut().insert(id.to_owned(), sound);
    });
    if muted || volume == 0 {
        core.cast::<ICoreWebView2_8>()?.SetIsMuted(true)?;
    }
    let tab = id.to_owned();
    let mut token = 0;
    core.cast::<ICoreWebView2_4>()?.add_FrameCreated(
        &FrameCreatedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                watch_frame(args.Frame()?, &tab, instance);
            }
            Ok(())
        })),
        &mut token,
    )?;
    core.AddScriptToExecuteOnDocumentCreated(&HSTRING::from(media::MEDIA_JS), None)?;
    for_new_documents(core, id, instance, volume)
}

/// Runs a script in the page, which is document 0, and in the frames inside it, or in only one
/// of them. Each answers with its number.
pub(super) unsafe fn run(
    core: &ICoreWebView2,
    (id, instance): (&str, u64),
    js: &str,
    only: Option<usize>,
    said: &mpsc::Sender<(usize, String)>,
) -> windows_core::Result<()> {
    let js = HSTRING::from(js);
    let answer = |at: usize| {
        let said = said.clone();
        ExecuteScriptCompletedHandler::create(Box::new(move |_, result: String| {
            let _ = said.send((at, result));
            Ok(())
        }))
    };
    if only.is_none_or(|at| at == 0) {
        core.ExecuteScript(&js, &answer(0))?;
    }
    let frames = with(id, instance, |s| s.frames.clone()).unwrap_or_default();
    for (at, frame) in (1..).zip(frames) {
        if only.is_none_or(|only| at == only) {
            if let Ok(frame) = frame.cast::<ICoreWebView2Frame2>() {
                let _ = frame.ExecuteScript(&js, &answer(at));
            }
        }
    }
    Ok(())
}

/// Keeps the volume for every document the tab opens from now on.
unsafe fn for_new_documents(
    core: &ICoreWebView2,
    id: &str,
    instance: u64,
    volume: i64,
) -> windows_core::Result<()> {
    let Some((old, turn)) = with(id, instance, |s| {
        s.turn += 1;
        s.touched |= volume != 100;
        (s.script.take(), s.turn)
    }) else {
        return Ok(());
    };
    if let Some(old) = old {
        core.RemoveScriptToExecuteOnDocumentCreated(&HSTRING::from(old))?;
    }
    if volume == 100 {
        return Ok(());
    }
    let (tab, later) = (id.to_owned(), core.clone());
    core.AddScriptToExecuteOnDocumentCreated(
        &HSTRING::from(script(volume, true)),
        &AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(move |_, added| {
            let kept = with(&tab, instance, |s| {
                let current = s.turn == turn;
                if current {
                    s.script = Some(added.clone());
                }
                current
            });
            if kept != Some(true) {
                let added = HSTRING::from(added);
                later.RemoveScriptToExecuteOnDocumentCreated(PCWSTR(added.as_ptr()))?;
            }
            Ok(())
        })),
    )
}

/// Sets how loud an open page is. `heard` gets an answer from each document: whether its sound
/// could be reached.
pub(super) unsafe fn set(
    core: &ICoreWebView2,
    id: &str,
    instance: u64,
    (volume, muted): (i64, bool),
    heard: mpsc::Sender<bool>,
) -> windows_core::Result<()> {
    core.cast::<ICoreWebView2_8>()?
        .SetIsMuted(muted || volume == 0)?;
    for_new_documents(core, id, instance, volume)?;
    // A tab that was never turned down has nothing in its pages, and stays that way.
    let touched = with(id, instance, |s| s.touched).unwrap_or(false);
    if volume == 0 || !touched {
        let _ = heard.send(true);
        return Ok(());
    }
    let js = HSTRING::from(script(volume, false));
    let answer = |heard: mpsc::Sender<bool>| {
        ExecuteScriptCompletedHandler::create(Box::new(move |_, result: String| {
            let _ = heard.send(result == "true");
            Ok(())
        }))
    };
    core.ExecuteScript(&js, &answer(heard.clone()))?;
    for frame in with(id, instance, |s| s.frames.clone()).unwrap_or_default() {
        if let Ok(frame) = frame.cast::<ICoreWebView2Frame2>() {
            let _ = frame.ExecuteScript(&js, &answer(heard.clone()));
        }
    }
    Ok(())
}

pub(super) fn forget(app: &AppHandle, id: &str) {
    let id = id.to_owned();
    let _ = app.run_on_main_thread(move || {
        SOUNDS.with(|all| all.borrow_mut().remove(&id));
    });
}
