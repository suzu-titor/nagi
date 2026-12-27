//! What WebView2 is told about an incognito page, and what it says of it.
use super::*;
use crate::error::Result;
use std::{cell::Cell, rc::Rc};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::Win32::{
    Foundation::E_ACCESSDENIED,
    UI::Input::KeyboardAndMouse::{
        GetKeyState, VIRTUAL_KEY, VK_CONTROL, VK_LWIN, VK_MENU, VK_RMENU, VK_RWIN, VK_SHIFT,
    },
};
use windows_core::{Interface, BOOL, PWSTR};

type Com = windows_core::Result<()>;

const MAX_FAVICON: usize = 256 * 1024;

pub(super) fn prepare(builder: WebviewBuilder, _: &Page) -> WebviewBuilder {
    builder
}

pub(super) fn begin(w: &Webview, page: Page, session: Uuid) -> Result<()> {
    native::dispatch(w, move |controller, core| unsafe {
        check(&core, session)?;
        settle(&core, &page)?;
        controller.SetZoomFactor(usual_zoom(&page.app))?;
        watch(&controller, &core, page)
    })
}

/// One size up or down, or for zero the usual one. WebView2 keeps it, as long as the profile lives.
pub(super) fn zoom(w: &Webview, step: i32) -> Result<()> {
    let usual = usual_zoom(w.app_handle());
    native::dispatch(w, move |controller, _| unsafe {
        let mut now = 1.0;
        controller.ZoomFactor(&mut now)?;
        controller.SetZoomFactor(match step {
            0 => usual,
            _ => tools::step(now, step > 0),
        })
    })
}

/// An old WebView2 can answer with an ordinary profile, which must never open a page.
unsafe fn check(core: &ICoreWebView2, session: Uuid) -> Com {
    let profile = core.cast::<ICoreWebView2_13>()?.Profile()?;
    let (mut private, mut name) = (BOOL::default(), PWSTR::null());
    profile.IsInPrivateModeEnabled(&mut private)?;
    profile.ProfileName(&mut name)?;
    let ours = take_pwstr(name).eq_ignore_ascii_case(&session.simple().to_string());
    if private.as_bool() && ours {
        Ok(())
    } else {
        Err(windows_core::Error::from_hresult(E_ACCESSDENIED))
    }
}

unsafe fn settle(core: &ICoreWebView2, page: &Page) -> Com {
    let app = &page.app;
    let settings = core.Settings()?;
    settings.SetIsWebMessageEnabled(false)?;
    settings.SetAreHostObjectsAllowed(false)?;
    let forms = settings.cast::<ICoreWebView2Settings4>()?;
    forms.SetIsPasswordAutosaveEnabled(false)?;
    forms.SetIsGeneralAutofillEnabled(false)?;
    native::apply_reputation_check(core, smart_screen_active(app));
    native::scheme(core, is_dark(app))?;
    let prefs = app.state::<crate::prefs::PrefsState>().get();
    crate::site::apply_tracking_on_core(core, prefs.privacy.tracking);
    crate::downloads::attach_private(core, app.clone())?;
    shield::webview::attach(core, app.clone(), page.id.clone())?;
    crate::frame::watch_page(core, app.clone(), page.id.clone())
}

unsafe fn text(read: impl FnOnce(*mut PWSTR) -> Com) -> windows_core::Result<String> {
    let mut raw = PWSTR::null();
    read(&mut raw)?;
    Ok(take_pwstr(raw))
}

unsafe fn flag(read: impl FnOnce(*mut BOOL) -> Com) -> windows_core::Result<bool> {
    let mut value = BOOL::default();
    read(&mut value)?;
    Ok(value.as_bool())
}

unsafe fn watch(controller: &ICoreWebView2Controller, core: &ICoreWebView2, page: Page) -> Com {
    watch_loading(core, &page)?;
    watch_requests(core, &page)?;
    watch_icon(core, &page)?;
    let own = page.clone();
    controller.add_AcceleratorKeyPressed(
        &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            args.map_or(Ok(()), |args| pressed(&own, &args))
        })),
        &mut 0,
    )
}

/// Where the page is, and whether it is on its way.
unsafe fn watch_loading(core: &ICoreWebView2, page: &Page) -> Com {
    let own = page.clone();
    core.add_HistoryChanged(
        &HistoryChangedEventHandler::create(Box::new(move |sender, _| {
            let Some(s) = sender else { return Ok(()) };
            if let Ok(url) = web_url(&text(|p| s.Source(p))?) {
                own.tell(json!({
                    "url": url.as_str(),
                    "back": flag(|p| s.CanGoBack(p))?,
                    "forward": flag(|p| s.CanGoForward(p))?,
                }));
            }
            Ok(())
        })),
        &mut 0,
    )?;
    let course = native::Course::follow(core)?;
    let (own, going) = (page.clone(), course.clone());
    core.add_NavigationStarting(
        &NavigationStartingEventHandler::create(Box::new(move |_, args| {
            let Some(a) = args else { return Ok(()) };
            // Mist may have stopped it already.
            if flag(|p| a.Cancel(p))? {
                return Ok(());
            }
            if web_url(&text(|p| a.Uri(p))?).is_err() {
                return a.SetCancel(true);
            }
            going.begins(&a)?;
            own.tell(json!({ "loading": true, "error": null }));
            Ok(())
        })),
        &mut 0,
    )?;
    let own = page.clone();
    core.add_NavigationCompleted(
        &NavigationCompletedEventHandler::create(Box::new(move |sender, args| {
            let (Some(s), Some(a)) = (sender, args) else {
                return Ok(());
            };
            // The empty page a new view begins with.
            if web_url(&text(|p| s.Source(p))?).is_err() {
                return Ok(());
            }
            match course.ends(&a, smart_screen_active(&own.app))? {
                Some(native::Outcome::Error(error)) => {
                    own.tell(json!({ "loading": false, "error": error }));
                }
                Some(_) => own.tell(json!({ "loading": false })),
                None => {}
            }
            Ok(())
        })),
        &mut 0,
    )?;
    let own = page.clone();
    core.add_ProcessFailed(
        &ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(a) = args {
                a.ProcessFailedKind(&mut kind)?;
            }
            if matches!(
                kind,
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                    | COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
            ) {
                let error = json!({ "code": "crash", "message": "The page stopped working." });
                own.tell(json!({ "loading": false, "error": error }));
            }
            Ok(())
        })),
        &mut 0,
    )
}

/// What a page asks for: rights, windows, other programs, a menu, to be closed.
unsafe fn watch_requests(core: &ICoreWebView2, page: &Page) -> Com {
    core.add_PermissionRequested(
        &PermissionRequestedEventHandler::create(Box::new(|_, args| {
            let Some(a) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            a.PermissionKind(&mut kind)?;
            // Windows keeps notices with the name of the site. WebView2 asks about the rest, and
            // an answer goes with the private profile.
            if kind == COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS {
                a.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
            }
            Ok(())
        })),
        &mut 0,
    )?;
    let watched = Watched(page.clone());
    core.cast::<ICoreWebView2_18>()?
        .add_LaunchingExternalUriScheme(
            &LaunchingExternalUriSchemeEventHandler::create(Box::new(move |_, args| {
                let _with_the_page = &watched;
                args.map_or(Ok(()), |a| a.SetCancel(true))
            })),
            &mut 0,
        )?;
    let own = page.clone();
    core.add_NewWindowRequested(
        &NewWindowRequestedEventHandler::create(Box::new(move |sender, args| {
            let Some(a) = args else { return Ok(()) };
            // Refused first. It becomes a tab beside this one, never a window of WebView2's.
            a.SetHandled(true)?;
            let Ok(url) = web_url(&text(|p| a.Uri(p))?) else {
                return Ok(());
            };
            let from = sender.map_or(Ok(String::new()), |s| text(|p| s.Source(p)))?;
            let mist = own.app.state::<shield::Shield>();
            if !mist.stops_window(url.as_str(), &from) {
                let asked = flag(|p| a.IsUserInitiated(p))?;
                own.tell(json!({ if asked { "popup" } else { "held" }: url.as_str() }));
            }
            Ok(())
        })),
        &mut 0,
    )?;
    let own = page.clone();
    core.add_WindowCloseRequested(
        &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
            own.tell(json!({ "close": true }));
            Ok(())
        })),
        &mut 0,
    )?;
    let own = page.clone();
    core.cast::<ICoreWebView2_11>()?.add_ContextMenuRequested(
        &ContextMenuRequestedEventHandler::create(Box::new(move |sender, args| {
            if let (Some(sender), Some(args)) = (sender, args) {
                crate::menu::ask(&own.app, own.id.clone(), &sender, &args)?;
            }
            Ok(())
        })),
        &mut 0,
    )
}

/// The site's icon, which goes to the window and nowhere else.
unsafe fn watch_icon(core: &ICoreWebView2, page: &Page) -> Com {
    // Older WebView2 runtimes have none to give.
    let Ok(icons) = core.cast::<ICoreWebView2_15>() else {
        return Ok(());
    };
    let own = page.clone();
    let newest = Rc::new(Cell::new(0u32));
    icons.add_FaviconChanged(
        &FaviconChangedEventHandler::create(Box::new(move |sender, _| {
            let Some(s) = sender else { return Ok(()) };
            let s = s.cast::<ICoreWebView2_15>()?;
            let turn = newest.get().wrapping_add(1);
            newest.set(turn);
            if text(|p| s.FaviconUri(p))?.is_empty() {
                own.tell(json!({ "icon": null }));
                return Ok(());
            }
            let (own, newest) = (own.clone(), newest.clone());
            s.GetFavicon(
                COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG,
                &GetFaviconCompletedHandler::create(Box::new(move |status, stream| {
                    if newest.get() == turn {
                        let bytes = stream
                            .filter(|_| status.is_ok())
                            .and_then(|s| native::read_stream_capped(&s, MAX_FAVICON));
                        let icon = bytes.and_then(|bytes| encode_favicon(&bytes));
                        own.tell(json!({ "icon": icon }));
                    }
                    Ok(())
                })),
            )
        })),
        &mut 0,
    )
}

/// Hands Nagi's own keys to the window. Finding and zooming stay WebView2's.
unsafe fn pressed(page: &Page, a: &ICoreWebView2AcceleratorKeyPressedEventArgs) -> Com {
    let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
    a.KeyEventKind(&mut kind)?;
    if !matches!(
        kind,
        COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN | COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN
    ) {
        return Ok(());
    }
    let mut key = 0;
    a.VirtualKey(&mut key)?;
    let down = |k: VIRTUAL_KEY| GetKeyState(k.0 as i32) < 0;
    // Ctrl with the right Alt is AltGr, which types characters.
    if down(VK_LWIN) || down(VK_RWIN) || (down(VK_CONTROL) && down(VK_RMENU)) {
        return Ok(());
    }
    let combo = crate::keys::combo_name(key, down(VK_CONTROL), down(VK_SHIFT), down(VK_MENU));
    let keys = page.app.state::<crate::keys::Forwarded>();
    if let Some(combo) = combo.filter(|c| keys.has(c) && !keys.is_tool(c)) {
        a.SetHandled(true)?;
        page.tell(json!({ "combo": combo }));
    }
    Ok(())
}
