//! The WebView2 half of the application rail. COM objects stay on the window's thread.
use super::*;
use crate::error::Result;
use tauri::{WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
use windows_core::{Interface, BOOL, PWSTR};

thread_local! {
    /// The last notification each app showed inside Nagi, to tell the page if it is chosen.
    static SHOWN: std::cell::RefCell<HashMap<String, ICoreWebView2Notification>> =
        std::cell::RefCell::new(HashMap::new());
}

fn run(
    w: &Webview,
    f: impl FnOnce(ICoreWebView2Controller, ICoreWebView2) -> windows_core::Result<()> + Send + 'static,
) -> Result<()> {
    let (tx, rx) = std::sync::mpsc::channel();
    w.with_webview(move |platform| unsafe {
        let controller = platform.controller();
        let result = controller
            .CoreWebView2()
            .and_then(|core| f(controller, core));
        let _ = tx.send(result);
    })?;
    rx.recv_timeout(Duration::from_secs(4))
        .map_err(|_| AppError::Unavailable("The app did not respond.".into()))?
        .map_err(|e| {
            AppError::Unavailable(format!("WebView2 could not complete the request ({e})."))
        })
}

pub(super) fn resume(w: &Webview) -> Result<()> {
    run(w, |_, core| unsafe {
        browser::set_memory_low(&core, false);
        core.cast::<ICoreWebView2_3>()?.Resume()
    })
}

pub(super) fn use_less_memory(w: &Webview) {
    let _ = run(w, |_, core| {
        browser::set_memory_low(&core, true);
        Ok(())
    });
}

pub(super) fn mute(w: &Webview, muted: bool) -> Result<()> {
    run(w, move |_, core| unsafe {
        core.cast::<ICoreWebView2_8>()?.SetIsMuted(muted)
    })
}

pub(super) fn go(w: &Webview, forward: bool) -> Result<()> {
    run(w, move |_, core| unsafe {
        if forward {
            core.GoForward()
        } else {
            core.GoBack()
        }
    })
}

/// Asks a closed panel's page to sleep. Woken meanwhile, it wakes again at once.
pub(super) fn suspend(w: &Webview, app: &AppHandle, id: &str, instance: u64, woken: u64) {
    let (app, id) = (app.clone(), id.to_owned());
    let _ = run(w, move |_, core| unsafe {
        // Asked again here, in case the news that it started playing is still on its way.
        let mut audio = BOOL::default();
        core.cast::<ICoreWebView2_8>()?
            .IsDocumentPlayingAudio(&mut audio)?;
        if audio.as_bool() {
            update(&app, &id, instance, |p| p.sounds(true));
            return Ok(());
        }
        let wv3 = core.cast::<ICoreWebView2_3>()?;
        let resume = wv3.clone();
        wv3.TrySuspend(&TrySuspendCompletedHandler::create(Box::new(
            move |result, asleep| {
                if result.is_ok() && asleep {
                    let apps = app.state::<SideApps>();
                    let still = lock(&apps.pages)
                        .get(&id)
                        .is_some_and(|p| p.instance == instance && p.woken == woken);
                    if still {
                        update(&app, &id, instance, |p| p.state.asleep = true);
                    } else {
                        let _ = resume.Resume();
                    }
                }
                Ok(())
            },
        )))
    });
}

/// Whether one of Nagi's windows has the keyboard, and whether it is this one.
fn front(app: &AppHandle, window: &str) -> (bool, bool) {
    let foreground = unsafe { GetForegroundWindow() };
    let mut process = 0;
    unsafe { GetWindowThreadProcessId(foreground, Some(&mut process)) };
    let ours = process == std::process::id();
    let this = app
        .get_window(window)
        .and_then(|w| w.hwnd().ok())
        .is_some_and(|h| h.0 == foreground.0);
    (ours, this)
}

unsafe fn text(read: impl FnOnce(*mut PWSTR) -> windows_core::Result<()>) -> String {
    let mut raw = PWSTR::null();
    if read(&mut raw).is_err() {
        return String::new();
    }
    take_pwstr(raw)
}

unsafe fn on_notification(
    app: &AppHandle,
    id: &str,
    args: &ICoreWebView2NotificationReceivedEventArgs,
) -> windows_core::Result<()> {
    let apps = app.state::<SideApps>();
    let allowed = lock(&apps.entries).get(id).is_some_and(|e| e.notify);
    let (popped, hidden) = lock(&apps.pages)
        .get(id)
        .map_or((false, true), |p| (p.state.popped, p.hidden.is_some()));
    let window = if popped {
        window_label(id)
    } else {
        MAIN_WINDOW.to_owned()
    };
    let (ours, this) = front(app, &window);
    let in_view = this && (popped || !hidden);
    let notification = args.Notification()?;
    match notice(allowed, ours, in_view) {
        Notice::Windows => {}
        Notice::Drop => {
            args.SetHandled(true)?;
            notification.ReportClosed()?;
        }
        Notice::Seen => {
            args.SetHandled(true)?;
            notification.ReportShown()?;
        }
        Notice::Inside => {
            args.SetHandled(true)?;
            notification.ReportShown()?;
            let title: String = text(|p| notification.Title(p)).chars().take(120).collect();
            let body: String = text(|p| notification.Body(p)).chars().take(200).collect();
            SHOWN.with(|shown| shown.borrow_mut().insert(id.to_owned(), notification));
            let _ = app.emit_to(
                UI_WEBVIEW,
                "apps:notification",
                json!({ "id": id, "title": title, "body": body }),
            );
        }
    }
    Ok(())
}

pub(super) fn clicked(app: &AppHandle, id: &str) -> Result<()> {
    {
        let id = id.to_owned();
        app.run_on_main_thread(move || {
            if let Some(notification) = SHOWN.with(|shown| shown.borrow_mut().remove(&id)) {
                // The page may have gone meanwhile, which changes nothing.
                let _ = unsafe { notification.ReportClicked() };
            }
        })?;
    }
    Ok(())
}

pub(super) fn forget(app: &AppHandle, id: &str) {
    {
        let id = id.to_owned();
        let _ = app.run_on_main_thread(move || {
            SHOWN.with(|shown| shown.borrow_mut().remove(&id));
        });
    }
}

/// A permission an app's page asks for. Notifications follow the app's own switch. The rest is
/// asked in Nagi, or by WebView2 itself in a window of its own, where Nagi has no room to ask.
unsafe fn on_permission(
    app: &AppHandle,
    id: &str,
    args: &ICoreWebView2PermissionRequestedEventArgs,
) -> windows_core::Result<()> {
    let mut kind = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
    args.PermissionKind(&mut kind)?;
    if kind == COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS {
        let origin = crate::site::normalize_origin(&text(|p| args.Uri(p))).ok();
        let apps = app.state::<SideApps>();
        let entry = lock(&apps.entries).get(id).cloned();
        // Only for the app's own site, never for something it embeds.
        let own = entry.as_ref().is_some_and(|e| {
            let page = lock(&apps.pages)
                .get(id)
                .and_then(|p| crate::site::normalize_origin(&p.state.url).ok());
            origin.is_some()
                && (origin == page || origin == crate::site::normalize_origin(e.url.as_str()).ok())
        });
        let allow = own && entry.is_some_and(|e| e.notify);
        // Not saved, so the switch decides again each time.
        if let Ok(args3) = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
            args3.SetSavesInProfile(false)?;
        }
        return args.SetState(if allow {
            COREWEBVIEW2_PERMISSION_STATE_ALLOW
        } else {
            COREWEBVIEW2_PERMISSION_STATE_DENY
        });
    }
    if state_of(app, id).popped {
        return Ok(());
    }
    crate::site::handle_permission_requested(app, id, args)
}

unsafe fn read_favicon(app: &AppHandle, id: &str, instance: u64, core: &ICoreWebView2) {
    let Ok(wv15) = core.cast::<ICoreWebView2_15>() else {
        return;
    };
    let (app, id) = (app.clone(), id.to_owned());
    let _ = wv15.GetFavicon(
        COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG,
        &GetFaviconCompletedHandler::create(Box::new(move |status, stream| {
            let icon = status
                .is_ok()
                .then_some(stream)
                .flatten()
                .and_then(|s| browser::read_stream_capped(&s, browser::MAX_FAVICON_BYTES))
                .and_then(|bytes| browser::encode_favicon(&bytes));
            if icon.is_some() {
                update(&app, &id, instance, |p| p.state.favicon = icon);
            }
            Ok(())
        })),
    );
}

unsafe fn read_history(app: &AppHandle, id: &str, instance: u64, core: &ICoreWebView2) {
    let (mut back, mut forward) = (BOOL::default(), BOOL::default());
    let _ = core.CanGoBack(&mut back);
    let _ = core.CanGoForward(&mut forward);
    let url = web_url(&text(|p| core.Source(p))).ok();
    update(app, id, instance, |p| {
        p.state.can_go_back = back.as_bool();
        p.state.can_go_forward = forward.as_bool();
        if let Some(url) = url {
            p.state.url = url.into();
        }
    });
}

/// Nothing can follow a page before it is there.
pub(super) fn prepare(
    builder: WebviewBuilder,
    _: &AppHandle,
    _: &str,
    _: u64,
    _: bool,
) -> WebviewBuilder {
    builder
}

/// Follows a new page and sends it to its address.
pub(super) fn begin(
    w: &Webview,
    app: &AppHandle,
    id: &str,
    instance: u64,
    muted: bool,
    url: Url,
) -> Result<()> {
    install(w, app, id, instance, muted)?;
    #[cfg(windows)]
    crate::shield::webview::prepare(w, app, id, url.as_str());
    Ok(w.navigate(url)?)
}

fn install(w: &Webview, app: &AppHandle, id: &str, instance: u64, muted: bool) -> Result<()> {
    let dark = browser::is_dark(app);
    let first = app.state::<browser::Browser>().claim_profile_init();
    let tracking = app
        .try_state::<crate::prefs::PrefsState>()
        .map(|p| p.get().privacy.tracking)
        .unwrap_or_default();
    let smart_screen = browser::smart_screen_active(app);
    let (app, id) = (app.clone(), id.to_owned());
    run(w, move |controller, core| unsafe {
        let mut token = 0;
        browser::scheme(&core, dark)?;
        if first {
            crate::site::apply_tracking_on_core(&core, tracking);
            crate::passwords::apply(&core, &app);
        }
        crate::frame::watch_page(&core, app.clone(), id.clone())?;
        core.Settings()?.SetIsWebMessageEnabled(false)?;
        core.Settings()?.SetAreHostObjectsAllowed(false)?;
        core.Settings()?.SetIsZoomControlEnabled(true)?;
        browser::apply_reputation_check(&core, smart_screen);
        crate::downloads::attach_download_handler(&core, app.clone(), &super::label(&id))?;
        crate::shield::webview::attach(&core, app.clone(), id.clone())?;
        if muted {
            core.cast::<ICoreWebView2_8>()?.SetIsMuted(true)?;
        }
        core.cast::<ICoreWebView2_18>()?
            .add_LaunchingExternalUriScheme(
                &LaunchingExternalUriSchemeEventHandler::create(Box::new(|_, args| {
                    if let Some(a) = args {
                        a.SetCancel(true)?
                    }
                    Ok(())
                })),
                &mut token,
            )?;

        let (a, i) = (app.clone(), id.clone());
        core.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    if !is_current(&a, &i, instance) {
                        return args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY);
                    }
                    on_permission(&a, &i, &args)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        // Older runtimes keep their own handling of notifications.
        if let Ok(wv24) = core.cast::<ICoreWebView2_24>() {
            let (a, i) = (app.clone(), id.clone());
            wv24.add_NotificationReceived(
                &NotificationReceivedEventHandler::create(Box::new(move |_, args| {
                    if let Some(args) = args {
                        if is_current(&a, &i, instance) {
                            on_notification(&a, &i, &args)?;
                        }
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        }
        // Only notes whether the person asked. The handler of `on_new_window` decides.
        let (a, i) = (app.clone(), id.clone());
        core.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut user = BOOL::default();
                    args.IsUserInitiated(&mut user)?;
                    let apps = a.state::<SideApps>();
                    if let Some(page) = lock(&apps.pages)
                        .get_mut(&i)
                        .filter(|p| p.instance == instance)
                    {
                        page.by_person = user.as_bool();
                    };
                }
                Ok(())
            })),
            &mut token,
        )?;
        let (a, i) = (app.clone(), id.clone());
        let course = browser::Course::follow(&core)?;
        let going = course.clone();
        core.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut cancel = BOOL::default();
                    args.Cancel(&mut cancel)?;
                    if cancel.as_bool() {
                        return Ok(());
                    }
                    if web_url(&text(|p| args.Uri(p))).is_err() {
                        return args.SetCancel(true);
                    }
                    crate::site::cancel_prompts_for_tab(&a, &i);
                    going.begins(&args)?;
                    update(&a, &i, instance, |p| {
                        p.state.loading = true;
                        p.state.error = None;
                    });
                }
                Ok(())
            })),
            &mut token,
        )?;
        let (a, i) = (app.clone(), id.clone());
        core.add_HistoryChanged(
            &HistoryChangedEventHandler::create(Box::new(move |sender, _| {
                if let Some(core) = sender {
                    read_history(&a, &i, instance, &core);
                }
                Ok(())
            })),
            &mut token,
        )?;
        // A site's password prompt is drawn over its page, so the page has to be in sight.
        if let Ok(wv10) = core.cast::<ICoreWebView2_10>() {
            let (a, i) = (app.clone(), id.clone());
            wv10.add_BasicAuthenticationRequested(
                &BasicAuthenticationRequestedEventHandler::create(Box::new(move |_, _| {
                    update(&a, &i, instance, |p| p.state.ready = true);
                    Ok(())
                })),
                &mut token,
            )?;
        }
        let (a, i) = (app.clone(), id.clone());
        core.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let Some(outcome) = course.ends(&args, smart_screen)? else {
                        return Ok(());
                    };
                    update(&a, &i, instance, |p| {
                        p.state.loading = false;
                        // A failed load or safety warning must come on screen at once.
                        p.state.ready |= outcome.is_trouble();
                        p.state.error = match outcome {
                            browser::Outcome::Error(err) => Some(err),
                            browser::Outcome::MaybeWarning { .. } | browser::Outcome::Ok { .. } => {
                                None
                            }
                        };
                    });
                }
                Ok(())
            })),
            &mut token,
        )?;
        let (a, i) = (app.clone(), id.clone());
        core.cast::<ICoreWebView2_8>()?
            .add_IsDocumentPlayingAudioChanged(
                &IsDocumentPlayingAudioChangedEventHandler::create(Box::new(move |sender, _| {
                    if let Some(core) = sender {
                        let mut audio = BOOL::default();
                        core.cast::<ICoreWebView2_8>()?
                            .IsDocumentPlayingAudio(&mut audio)?;
                        update(&a, &i, instance, |p| p.sounds(audio.as_bool()));
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        if let Ok(wv15) = core.cast::<ICoreWebView2_15>() {
            let (a, i) = (app.clone(), id.clone());
            wv15.add_FaviconChanged(
                &FaviconChangedEventHandler::create(Box::new(move |sender, _| {
                    if let Some(core) = sender {
                        read_favicon(&a, &i, instance, &core);
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        }
        let (a, i) = (app.clone(), id.clone());
        core.cast::<ICoreWebView2_11>()?.add_ContextMenuRequested(
            &ContextMenuRequestedEventHandler::create(Box::new(move |sender, args| {
                if let (Some(sender), Some(args)) = (sender, args) {
                    // In a window of its own there is no interface to draw the menu.
                    if is_current(&a, &i, instance) && !state_of(&a, &i).popped {
                        crate::menu::ask(&a, i.clone(), &sender, &args)?;
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        let (a, i) = (app.clone(), id.clone());
        core.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                    args.ProcessFailedKind(&mut kind)?;
                    if matches!(
                        kind,
                        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                            | COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
                    ) {
                        update(&a, &i, instance, |p| {
                            p.state.loading = false;
                            p.state.error = Some(
                                json!({ "code": "crash", "message": "The page stopped working." }),
                            );
                        });
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        // A page that closes itself leaves nothing to show. Opening the app loads it again.
        let (a, i) = (app.clone(), id.clone());
        core.add_WindowCloseRequested(
            &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                if is_current(&a, &i, instance) {
                    let (app, id) = (a.clone(), i.clone());
                    std::thread::spawn(move || {
                        let apps = app.state::<SideApps>();
                        let _gate = lock(&apps.gate);
                        if is_current(&app, &id, instance) {
                            destroy(&app, &id);
                        }
                    });
                }
                Ok(())
            })),
            &mut token,
        )?;
        let (a, i) = (app.clone(), id.clone());
        controller.add_AcceleratorKeyPressed(
            &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
                args.KeyEventKind(&mut kind)?;
                if !is_current(&a, &i, instance)
                    || !matches!(
                        kind,
                        COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                            | COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN
                    )
                {
                    return Ok(());
                }
                let key = crate::keys::key_of(&args)?;
                if let Some(combo) = crate::keys::pressed(key).filter(|combo| {
                    // An app searches and zooms with WebView2's own keys.
                    let keys = a.state::<crate::keys::Forwarded>();
                    keys.has(combo) && !keys.is_tool(combo)
                }) {
                    args.SetHandled(true)?;
                    let _ = a.emit_to(
                        UI_WEBVIEW,
                        "apps:shortcut",
                        json!({ "id": i, "combo": combo }),
                    );
                }
                Ok(())
            })),
            &mut token,
        )?;
        Ok(())
    })
}

pub(super) fn sign_in(
    app: &AppHandle,
    url: &Url,
    features: engine::NewWindow,
) -> NewWindowResponse<engine::Engine> {
    match sign_in_window(app, url, features) {
        Some(window) => NewWindowResponse::Create { window },
        None => NewWindowResponse::Deny,
    }
}

/// A plain window that shows where it is, keeps its opener and has nothing of Nagi in it.
fn sign_in_window(
    app: &AppHandle,
    url: &Url,
    features: engine::NewWindow,
) -> Option<WebviewWindow> {
    let n = app.state::<SideApps>().next.fetch_add(1, Ordering::Relaxed);
    let builder = WebviewWindowBuilder::new(
        app,
        format!("signin-{n}"),
        WebviewUrl::External("about:blank".parse().expect("a fixed address")),
    )
    .inner_size(520.0, 700.0)
    .min_inner_size(360.0, 400.0)
    .window_features(features)
    .title(url.host_str().unwrap_or("Sign in"))
    .scroll_bar_style(ScrollBarStyle::FluentOverlay)
    .on_navigation(|u| u.as_str() == "about:blank" || web_url(u.as_str()).is_ok())
    .on_new_window(|_, _| NewWindowResponse::Deny);
    let window = builder.build().ok()?;
    install_popup(&window, app);
    Some(window)
}

/// A page of its own to sign in on, over the window it was asked for in. It is of the tabs'
/// profile, so whoever is signed in there presses once. `closed` hears when the person closes it.
pub(crate) fn sign_in_page(
    app: &AppHandle,
    over: &tauri::Window,
    url: Url,
    title: &str,
    closed: impl Fn() + Send + 'static,
) -> Option<String> {
    const SIZE: (f64, f64) = (520.0, 700.0);
    let n = app.state::<SideApps>().next.fetch_add(1, Ordering::Relaxed);
    let label = format!("signin-{n}");
    let handle = app.clone();
    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url))
        .data_directory(app.state::<Store>().1.join("pages"))
        .browser_extensions_enabled(true)
        .inner_size(SIZE.0, SIZE.1)
        .min_inner_size(360.0, 400.0)
        .title(format!("Sign in to {title}"))
        .scroll_bar_style(ScrollBarStyle::FluentOverlay)
        .on_navigation(|u| u.as_str() == "about:blank" || web_url(u.as_str()).is_ok())
        // "Continue with Google" and the like open one of their own.
        .on_new_window(move |url, features| {
            sign_in_window(&handle, &url, features).map_or(NewWindowResponse::Deny, |window| {
                NewWindowResponse::Create { window }
            })
        });
    if let Some(args) = browser::pages_browser_args(app) {
        builder = builder.additional_browser_args(&args);
    }
    let place = over.scale_factor().ok().zip(over.outer_position().ok());
    if let Some(((scale, at), size)) = place.zip(over.outer_size().ok()) {
        let (at, size) = (at.to_logical::<f64>(scale), size.to_logical::<f64>(scale));
        let x = at.x + (size.width - SIZE.0) / 2.0;
        let y = at.y + ((size.height - SIZE.1) / 2.0).max(0.0);
        builder = builder.position(x, y);
    }
    #[cfg(windows)]
    if let Ok(owner) = over.hwnd() {
        builder = builder.owner_raw(owner);
    }
    let window = builder.build().ok()?;
    install_popup(&window, app);
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            closed();
        }
    });
    Some(label)
}

/// The window for signing in: pages in it reach nothing of Nagi's, and it closes when the
/// page asks to. Its title follows the site, since it has no address bar.
fn install_popup(window: &WebviewWindow, app: &AppHandle) {
    let (handle, label) = (app.clone(), window.label().to_owned());
    let smart_screen = browser::smart_screen_active(app);
    // Not waited for: this runs on the thread that would have to answer.
    let _ = window.with_webview(move |platform| unsafe {
        let Ok(core) = platform.controller().CoreWebView2() else {
            return;
        };
        let mut token = 0;
        if let Ok(settings) = core.Settings() {
            let _ = settings.SetIsWebMessageEnabled(false);
            let _ = settings.SetAreHostObjectsAllowed(false);
        }
        browser::apply_reputation_check(&core, smart_screen);
        let _ = crate::downloads::attach_download_handler(&core, handle.clone(), &label);
        let _ = crate::shield::webview::attach(&core, handle.clone(), label.clone());
        if let Ok(wv18) = core.cast::<ICoreWebView2_18>() {
            let _ = wv18.add_LaunchingExternalUriScheme(
                &LaunchingExternalUriSchemeEventHandler::create(Box::new(|_, args| {
                    if let Some(a) = args {
                        a.SetCancel(true)?
                    }
                    Ok(())
                })),
                &mut token,
            );
        }
        let (a, l) = (handle.clone(), label.clone());
        let _ = core.add_WindowCloseRequested(
            &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                crate::shield::forget_in(&a, &l);
                if let Some(window) = a.get_webview_window(&l) {
                    let _ = window.destroy();
                }
                Ok(())
            })),
            &mut token,
        );
        let (a, l) = (handle.clone(), label.clone());
        let _ = core.add_SourceChanged(
            &SourceChangedEventHandler::create(Box::new(move |sender, _| {
                let Some(core) = sender else { return Ok(()) };
                let url = web_url(&text(|p| core.Source(p))).ok();
                if let Some((window, url)) = a.get_webview_window(&l).zip(url) {
                    let _ = window.set_title(url.host_str().unwrap_or("Sign in"));
                }
                Ok(())
            })),
            &mut token,
        );
    });
}

/// A tab's page took the keyboard, which lets a panel that is not pinned leave.
pub(crate) unsafe fn watch_focus(
    controller: &ICoreWebView2Controller,
    app: AppHandle,
) -> windows_core::Result<()> {
    controller.add_GotFocus(
        &FocusChangedEventHandler::create(Box::new(move |_, _| {
            let _ = app.emit_to(UI_WEBVIEW, "apps:page-focused", ());
            Ok(())
        })),
        &mut 0,
    )
}
