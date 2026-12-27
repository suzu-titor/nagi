//! The system web view half of the application rail.
use super::*;
use crate::error::Result;

pub(super) fn resume(w: &Webview) -> Result<()> {
    w.show()?;
    Ok(())
}

pub(super) fn use_less_memory(_w: &Webview) {}

pub(super) fn mute(w: &Webview, muted: bool) -> Result<()> {
    w.with_webview(move |platform| {
        #[cfg(target_os = "linux")]
        {
            use webkit2gtk::WebViewExt;
            platform.inner().set_is_muted(muted);
        }
        #[cfg(target_os = "macos")]
        {
            unsafe {
                let view = &*(platform.inner() as *mut objc2_web_kit::WKWebView);
                view.setAllMediaPlaybackSuspended_completionHandler(muted, None);
            }
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        {
            let _ = (platform, muted);
        }
    })?;
    Ok(())
}

pub(super) fn go(w: &Webview, forward: bool) -> Result<()> {
    w.eval(if forward {
        "history.forward()"
    } else {
        "history.back()"
    })?;
    Ok(())
}

pub(super) fn suspend(w: &Webview, app: &AppHandle, id: &str, instance: u64, woken: u64) {
    let still = lock(&app.state::<SideApps>().pages)
        .get(id)
        .is_some_and(|p| p.instance == instance && p.woken == woken);
    if still {
        let _ = w.hide();
        update(app, id, instance, |p| p.state.asleep = true);
    }
}

pub(super) fn clicked(_app: &AppHandle, _id: &str) -> Result<()> {
    Ok(())
}

pub(super) fn forget(_app: &AppHandle, _id: &str) {}

pub(super) fn install(
    w: &Webview,
    app: &AppHandle,
    id: &str,
    instance: u64,
    muted: bool,
) -> Result<()> {
    mute(w, muted)?;
    let (app, id) = (app.clone(), id.to_owned());
    let view = w.clone();
    w.with_webview(move |platform| {
        #[cfg(target_os = "linux")]
        {
            use webkit2gtk::{LoadEvent, WebViewExt};
            platform.inner().connect_load_changed(move |view, event| {
                if event != LoadEvent::Finished && event != LoadEvent::Committed {
                    return;
                }
                let url = view.uri().map(|u| u.to_string()).unwrap_or_default();
                update(&app, &id, instance, |p| {
                    p.state.loading = event != LoadEvent::Finished;
                    p.state.can_go_back = view.can_go_back();
                    p.state.can_go_forward = view.can_go_forward();
                    if web_url(&url).is_ok() {
                        p.state.url = url;
                    }
                    if event == LoadEvent::Finished {
                        p.state.ready = true;
                    }
                });
            });
        }
        #[cfg(target_os = "macos")]
        {
            let _ = platform;
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_millis(250));
                let Ok(url) = view.url() else { break };
                update(&app, &id, instance, |p| {
                    p.state.loading = false;
                    p.state.ready = true;
                    if web_url(url.as_str()).is_ok() {
                        p.state.url = url.to_string();
                    }
                });
            });
        }
        #[cfg(target_os = "linux")]
        let _ = view;
    })?;
    Ok(())
}

pub(super) fn install_popup(window: &WebviewWindow, app: &AppHandle) {
    let (handle, label) = (app.clone(), window.label().to_owned());
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::CloseRequested { .. }) {
            crate::shield::forget_in(&handle, &label);
        }
    });
}
