//! How loud one tab is. WebKit can mute a page; quieter than that is done in the page.
use super::*;

const VOLUME_JS: &str = include_str!("volume.js");

fn script(volume: i64, early: bool) -> String {
    format!(
        "({})({}, {})",
        VOLUME_JS,
        volume as f64 / 100.0,
        if early { "true" } else { "false" }
    )
}

pub(super) fn prepare(w: &Webview, t: &Tab, _instance: u64) -> Result<()> {
    apply(w, t.volume, t.muted, true)
}

pub(super) fn set(
    w: &Webview,
    _id: &str,
    _instance: u64,
    (volume, muted): (i64, bool),
    heard: mpsc::Sender<bool>,
) -> Result<()> {
    apply(w, volume, muted, false)?;
    let _ = heard.send(true);
    Ok(())
}

pub(super) fn forget(_app: &AppHandle, _id: &str) {}

fn apply(w: &Webview, volume: i64, muted: bool, early: bool) -> Result<()> {
    let silent = muted || volume == 0;
    w.with_webview(move |platform| {
        #[cfg(target_os = "linux")]
        {
            use webkit2gtk::WebViewExt;
            platform.inner().set_is_muted(silent);
        }
        #[cfg(target_os = "macos")]
        {
            unsafe {
                let view = &*(platform.inner() as *mut objc2_web_kit::WKWebView);
                view.setAllMediaPlaybackSuspended_completionHandler(silent, None);
            }
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        {
            let _ = (platform, silent);
        }
    })?;
    if !silent && volume != 100 {
        let _ = w.eval(script(volume, early));
    }
    Ok(())
}
