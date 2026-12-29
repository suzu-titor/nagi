//! What the browser engine is told about passwords. Runs on the thread that owns the pages.
use super::{Keeper, PasswordManager, Passwords, Place, MANAGERS};
use crate::{
    error::{AppError, Result},
    store::Store,
};
use std::{
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        mpsc, Mutex, PoisonError,
    },
    time::Duration,
};
use tauri::{
    webview::{NewWindowResponse, ScrollBarStyle, WebviewBuilder},
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, Window,
};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::Win32::UI::Input::KeyboardAndMouse::VK_ESCAPE;
use windows_core::{Interface, BOOL, HSTRING, PWSTR};

fn profile(core: &ICoreWebView2) -> windows_core::Result<ICoreWebView2Profile> {
    unsafe { core.cast::<ICoreWebView2_13>()?.Profile() }
}

/// Makes the profile follow the choice. A runtime too old for a part of it goes without.
pub fn apply(core: &ICoreWebView2, app: &AppHandle) {
    let keeper = app.state::<Passwords>().lock().keeper;
    let Ok(profile) = profile(core) else { return };
    unsafe {
        if let Ok(profile) = profile.cast::<ICoreWebView2Profile6>() {
            let _ = profile.SetIsPasswordAutosaveEnabled(keeper == Keeper::Nagi);
        }
        let Ok(profile) = profile.cast::<ICoreWebView2Profile7>() else {
            return;
        };
        let (app, own) = (app.clone(), profile.clone());
        let _ = profile.GetBrowserExtensions(&ProfileGetBrowserExtensionsCompletedHandler::create(
            Box::new(move |status, list| {
                if status.is_ok() {
                    if let Some(list) = list {
                        settle(&app, &own, &list)?;
                    }
                }
                Ok(())
            }),
        ));
    }
}

/// Takes out managers that are no longer chosen and puts in the one that is. The browser keeps it
/// from then on. Putting the same copy in again would start the manager anew and cut it off from
/// the pages that are open, which it could then not fill in, so that is only done for a newer one.
/// What a manager has saved stays.
unsafe fn settle(
    app: &AppHandle,
    profile: &ICoreWebView2Profile7,
    list: &ICoreWebView2BrowserExtensionList,
) -> windows_core::Result<()> {
    let chosen = super::folder(app);
    let keeper = app.state::<Passwords>().lock().keeper.manager();
    let mut there = false;
    let mut count = 0;
    list.Count(&mut count)?;
    for i in 0..count {
        let extension = list.GetValueAtIndex(i)?;
        let mut id = PWSTR::null();
        extension.Id(&mut id)?;
        let id = take_pwstr(id);
        let ours = MANAGERS.iter().any(|m| m.id == id);
        if ours && keeper.is_none_or(|k| k.id != id) {
            extension.Remove(&BrowserExtensionRemoveCompletedHandler::create(Box::new(
                |_| Ok(()),
            )))?;
        } else if ours {
            let mut on = BOOL::default();
            extension.IsEnabled(&mut on)?;
            there = on.as_bool();
        }
    }
    if let Some((_, folder)) = chosen {
        if there && super::is_in(&folder) {
            return Ok(());
        }
        let copy = folder.clone();
        profile.AddBrowserExtension(
            &HSTRING::from(folder.as_path()),
            &ProfileAddBrowserExtensionCompletedHandler::create(Box::new(move |status, _| {
                if status.is_ok() {
                    super::put_in(&copy);
                }
                Ok(())
            })),
        )?;
    }
    Ok(())
}

/// A manager says that its button has no popup now, and a browser then lets it open a page of
/// its own. Here the small window goes to that page. The manager may still be starting, so it
/// is asked for a while, and only from its popup.
fn ask_for_start(page: &str) -> String {
    format!(
        r#"if (!location.pathname.startsWith("/app/") && globalThis.chrome?.action) {{
  let left = 20;
  const ask = async () => {{
    if (!(await chrome.action.getPopup({{}}))) location.replace("{page}");
    else if (--left) setTimeout(ask, 400);
  }};
  ask();
}}"#
    )
}

/// A link to the web, such as the one to sign in, is a page like any other.
fn to_a_tab(app: &AppHandle, ui: &str, url: &str) {
    if let Ok(url) = crate::browser::web_url(url) {
        let _ = app.emit_to(ui, "passwords:close", ());
        let url = serde_json::json!({ "url": url.as_str() });
        let _ = app.emit_to(ui, "app:open-url", url);
    }
}

/// How often a manager that is not ready is asked again, and how long each time is waited.
const TRIES: u32 = 40;
const PAUSE: Duration = Duration::from_millis(400);

fn ask_again(page: tauri::Webview, target: HSTRING) {
    std::thread::spawn(move || {
        std::thread::sleep(PAUSE);
        let _ = page.with_webview(move |platform| unsafe {
            if let Ok(core) = platform.controller().CoreWebView2() {
                let _ = core.Navigate(&target);
            }
        });
    });
}

/// The number of the manager's page, which is part of its name. One that was closed a moment ago
/// may still have the last one.
static TURN: AtomicU32 = AtomicU32::new(0);
/// In which window there is a page, and of which manager. Never taken on the main thread, which
/// making a page waits for.
static WHOSE: Mutex<Option<(String, &'static str)>> = Mutex::new(None);
/// The sheet is on screen.
static OPEN: AtomicBool = AtomicBool::new(false);
/// The page has something to show.
static READY: AtomicBool = AtomicBool::new(false);

fn name(turn: u32) -> String {
    format!("passwords-{turn}")
}

/// The manager's page. It stays ready while the sheet is closed.
fn now(app: &AppHandle) -> Option<tauri::Webview> {
    app.get_webview(&name(TURN.load(Ordering::Relaxed)))
}

fn rectangle(place: Place) -> tauri::Rect {
    tauri::Rect {
        position: PhysicalPosition::new(place.x, place.y).into(),
        size: PhysicalSize::new(place.width.max(1), place.height.max(1)).into(),
    }
}

fn show_ready(page: &tauri::Webview) {
    if OPEN.load(Ordering::Relaxed) && READY.load(Ordering::Relaxed) {
        let _ = page.show();
        crate::frame::fit_corners(page.app_handle(), page.label());
        let _ = page.set_focus();
    }
}

/// The page of this manager in this window, made if there is none or only another one. Hidden
/// until the sheet asks for it.
fn ensure(
    window: &Window,
    manager: &'static PasswordManager,
    place: Place,
) -> Result<tauri::Webview> {
    let app = window.app_handle();
    let mut whose = WHOSE.lock().unwrap_or_else(PoisonError::into_inner);
    let wanted = Some((window.label().to_owned(), manager.id));
    if *whose == wanted {
        if let Some(page) = now(app) {
            return Ok(page);
        }
    }
    take_away(app);
    *whose = None;
    let page = make(window, manager, place)?;
    *whose = wanted;
    Ok(page)
}

fn make(window: &Window, manager: &PasswordManager, place: Place) -> Result<tauri::Webview> {
    let app = window.app_handle().clone();
    READY.store(false, Ordering::Relaxed);
    let turn = TURN.fetch_add(1, Ordering::Relaxed) + 1;
    crate::browser::with_pages_profile(&app, |_| Ok(()))?;
    let own = format!("chrome-extension://{}/", manager.id);
    let address = format!("{own}{}", manager.popup);
    let start = manager
        .start
        .map(|page| ask_for_start(&format!("{own}{page}")));
    let ui = crate::windowing::ui_of(window.label());
    let (from_link, from_window) = ((app.clone(), ui.clone()), (app.clone(), ui.clone()));
    let smart_screen = crate::browser::smart_screen_active(&app);
    let mut builder = WebviewBuilder::new(
        name(turn),
        WebviewUrl::External("about:blank".parse().expect("a fixed address")),
    )
    .data_directory(app.state::<Store>().1.join("pages"))
    .browser_extensions_enabled(true)
    .focused(false)
    .scroll_bar_style(ScrollBarStyle::FluentOverlay)
    .on_navigation(move |u| {
        let stays = u.as_str() == "about:blank" || u.as_str().starts_with(&own);
        if !stays {
            to_a_tab(&from_link.0, &from_link.1, u.as_str());
        }
        stays
    })
    .on_new_window(move |u, _| {
        to_a_tab(&from_window.0, &from_window.1, u.as_str());
        NewWindowResponse::Deny
    });
    if let Some(args) = crate::browser::pages_browser_args(&app) {
        builder = builder.additional_browser_args(&args);
    }
    let bounds = rectangle(place);
    let page = window.add_child(builder, bounds.position, bounds.size)?;
    page.hide()?;
    let ready = page.clone();
    let own_app = app.clone();
    page.with_webview(move |platform| unsafe {
        let controller = platform.controller();
        let Ok(core) = controller.CoreWebView2() else {
            return;
        };
        if let Ok(settings) = core.Settings() {
            let _ = settings.SetIsWebMessageEnabled(false);
            let _ = settings.SetAreHostObjectsAllowed(false);
        }
        crate::browser::apply_reputation_check(&core, smart_screen);
        let mut tries = TRIES;
        let (again, target) = (ready.clone(), HSTRING::from(&address));
        let done = NavigationCompletedEventHandler::create(Box::new(move |core, args| {
            let (Some(core), Some(args)) = (core, args) else {
                return Ok(());
            };
            let (mut at, mut arrived) = (PWSTR::null(), BOOL::default());
            core.Source(&mut at)?;
            args.IsSuccess(&mut arrived)?;
            if !take_pwstr(at).starts_with("chrome-extension:") {
                return Ok(());
            }
            // The browser may still be putting the manager in, and blocks its pages until then.
            if !arrived.as_bool() && tries > 0 {
                tries -= 1;
                // It is not merely on its way. The browser may have lost it.
                if tries == TRIES / 2 {
                    super::take_out(&own_app);
                    apply(&core, &own_app);
                }
                ask_again(again.clone(), target.clone());
                return Ok(());
            }
            if let Some(start) = &start {
                let nothing = ExecuteScriptCompletedHandler::create(Box::new(|_, _| Ok(())));
                core.ExecuteScript(&HSTRING::from(start), &nothing)?;
            }
            if TURN.load(Ordering::Relaxed) == turn {
                READY.store(true, Ordering::Relaxed);
                show_ready(&ready);
            }
            Ok(())
        }));
        let _ = core.add_NavigationCompleted(&done, &mut 0);
        // Escape closes it, as it closes every menu.
        let keys = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let (mut kind, mut key) = (COREWEBVIEW2_KEY_EVENT_KIND::default(), 0);
            args.KeyEventKind(&mut kind)?;
            args.VirtualKey(&mut key)?;
            if kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && key == u32::from(VK_ESCAPE.0) {
                args.SetHandled(true)?;
                let _ = app.emit_to(ui.as_str(), "passwords:close", ());
            }
            Ok(())
        }));
        let _ = controller.add_AcceleratorKeyPressed(&keys, &mut 0);
        let _ = core.Navigate(&HSTRING::from(address));
    })?;
    Ok(page)
}

/// Makes the kept page the one of the choice. On a thread of its own, since this may be asked for
/// on the main one.
pub fn follow(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || prepare(&app));
}

/// Keeps the manager's page ready and hidden while a manager is chosen.
pub fn prepare(app: &AppHandle) -> Result<()> {
    let Some((manager, _)) = super::folder(app) else {
        destroy(app);
        return Ok(());
    };
    // The one of another window is ready too, and may be on screen there.
    let kept = {
        let whose = WHOSE.lock().unwrap_or_else(PoisonError::into_inner);
        whose.as_ref().is_some_and(|(_, id)| *id == manager.id)
    };
    if kept && now(app).is_some() {
        return Ok(());
    }
    let window = app
        .get_window(crate::MAIN_WINDOW)
        .ok_or_else(|| AppError::Unavailable("Nagi's window is gone.".into()))?;
    let hidden = Place {
        x: -100,
        y: -100,
        width: 1,
        height: 1,
    };
    ensure(&window, manager, hidden)?;
    Ok(())
}

/// Wakes the manager's background, for when the pointer rests on its button.
pub fn wake(app: &AppHandle) {
    let Some(page) = now(app) else {
        let _ = prepare(app);
        return;
    };
    let _ = page.with_webview(|platform| unsafe {
        if let Ok(core) = platform.controller().CoreWebView2() {
            let nothing = ExecuteScriptCompletedHandler::create(Box::new(|_, _| Ok(())));
            let _ = core.ExecuteScript(&HSTRING::from("void 0"), &nothing);
        }
    });
}

/// The manager's own page inside a sheet of the interface, as a menu of the browser. It reaches
/// nothing of Nagi's, and links in it to the web open in Nagi's tabs, never here. It is not seen
/// before it has something to show.
pub fn open(window: &Window, manager: &'static PasswordManager, place: Place) -> Result<String> {
    OPEN.store(true, Ordering::Relaxed);
    let page = ensure(window, manager, place)?;
    page.set_bounds(rectangle(place))?;
    show_ready(&page);
    Ok(page.label().into())
}

/// Follows the sheet it is in.
pub fn place(app: &AppHandle, at: Place) -> Result<()> {
    if let Some(page) = now(app) {
        page.set_bounds(rectangle(at))?;
        if OPEN.load(Ordering::Relaxed) {
            crate::frame::fit_corners(app, page.label());
        }
    }
    Ok(())
}

pub fn close(app: &AppHandle) {
    OPEN.store(false, Ordering::Relaxed);
    if let Some(page) = now(app) {
        crate::frame::drop_corners(app, page.label());
        let _ = page.hide();
    }
    crate::browser::front_again(app);
}

fn take_away(app: &AppHandle) {
    READY.store(false, Ordering::Relaxed);
    let Some(page) = now(app) else { return };
    TURN.fetch_add(1, Ordering::Relaxed);
    crate::frame::drop_corners(app, page.label());
    let _ = page.hide();
    let _ = page.close();
}

/// Takes the kept page away, when no manager is chosen.
fn destroy(app: &AppHandle) {
    let mut whose = WHOSE.lock().unwrap_or_else(PoisonError::into_inner);
    if whose.take().is_some() {
        OPEN.store(false, Ordering::Relaxed);
        take_away(app);
    }
}

pub fn forget(app: &AppHandle) -> Result<()> {
    let (tx, rx) = mpsc::channel();
    crate::browser::with_pages_profile(app, move |core| unsafe {
        profile(core)?
            .cast::<ICoreWebView2Profile2>()?
            .ClearBrowsingData(
                COREWEBVIEW2_BROWSING_DATA_KINDS_PASSWORD_AUTOSAVE,
                &ClearBrowsingDataCompletedHandler::create(Box::new(move |status| {
                    let _ = tx.send(status.is_ok());
                    Ok(())
                })),
            )
    })?;
    match rx.recv_timeout(Duration::from_secs(20)) {
        Ok(true) => Ok(()),
        _ => Err(AppError::Unavailable(
            "The saved passwords could not be forgotten. Try again.".into(),
        )),
    }
}
