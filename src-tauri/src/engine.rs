//! Nagi is built with one of two browser engines: the WebView2 that comes with Windows, or a
//! Chromium of its own (`src-cef`, docs/CEF.md). Every module that talks to the engine has a
//! twin in `cef/`. This is the little that the rest of Nagi needs to know of the difference.

pub(crate) use chosen::*;

pub(crate) const CHROMIUM: bool = cfg!(feature = "cef");

/// What a step on the engine's own thread answers.
#[cfg(windows)]
pub(crate) type Done = windows_core::Result<()>;

#[cfg(not(feature = "cef"))]
mod chosen {
    use crate::users::Users;
    use std::path::{Path, PathBuf};
    use tauri::{AppHandle, Url, Webview, WebviewUrl, Window, Wry};
    #[cfg(windows)]
    use windows::Win32::Foundation::HWND;

    pub type Engine = Wry;
    /// One page, as the engine's own thread sees it.
    #[cfg(windows)]
    pub(crate) type Core = webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2;
    pub(crate) type NewWindow = tauri::webview::NewWindowFeatures;
    pub(crate) type WebviewBuilder = tauri::webview::WebviewBuilder<Wry>;

    pub(crate) fn builder() -> tauri::Builder<Wry> {
        tauri::Builder::default()
    }

    /// Which Chromium this is, such as "140.0.0.0".
    pub(crate) fn version() -> String {
        tauri::webview_version().unwrap_or_else(|_| "140.0.0.0".into())
    }

    /// Where a page begins. It is sent to its own address once Nagi follows it.
    pub(crate) fn first(_: &Url) -> WebviewUrl {
        WebviewUrl::External("about:blank".parse().expect("a fixed address"))
    }

    pub(crate) fn add_child(
        window: &Window,
        builder: WebviewBuilder,
        at: impl Into<tauri::Position>,
        size: impl Into<tauri::Size>,
    ) -> tauri::Result<Webview> {
        window.add_child(builder, at, size)
    }

    pub(crate) fn tell_size(
        _when: &str,
        _window: &Window,
        _page: &Webview,
        _asked: Option<tauri::Size>,
    ) {
    }

    /// Where a profile of the person's lives: that of the pages, or of the interface.
    pub(crate) fn profile(data: &Path, name: &str) -> PathBuf {
        data.join(name)
    }

    pub(crate) fn users(data: PathBuf) -> std::io::Result<(Users, PathBuf)> {
        Users::open(data)
    }

    /// The last incognito window has closed. WebView2's profile went with its pages.
    pub(crate) fn private_ended(_: &AppHandle, _: uuid::Uuid) {}

    /// Does something with the window that a page is in, on the thread it belongs to.
    #[cfg(windows)]
    pub(crate) fn with_host(
        w: &Webview,
        f: impl FnOnce(Option<HWND>) + Send + 'static,
    ) -> tauri::Result<()> {
        w.with_webview(move |platform| {
            let mut host = HWND::default();
            let there = unsafe { platform.controller().ParentWindow(&mut host) };
            f(there.is_ok().then_some(host));
        })
    }

    /// Tells a page that its window is somewhere else now.
    pub(crate) fn has_moved(w: &Webview) {
        let _ = w.with_webview(|platform| unsafe {
            let _ = platform.controller().NotifyParentWindowPositionChanged();
        });
    }

    /// What an interface needs from the engine before it exists. Here that comes after.
    pub(crate) fn start_again(app: &AppHandle) -> ! {
        app.restart()
    }

    pub(crate) fn in_front(window: &Window) -> bool {
        window.is_focused().unwrap_or(true)
    }

    pub(crate) fn interface(builder: WebviewBuilder, _: &AppHandle, _: &str) -> WebviewBuilder {
        builder
    }
}

#[cfg(feature = "cef")]
mod chosen {
    use crate::users::Users;
    use std::path::{Path, PathBuf};
    use tauri::{AppHandle, Url, Webview, WebviewUrl, Window};
    use tauri_runtime_cef::{
        cef::{ImplBrowser, ImplBrowserHost},
        WebviewCefExt,
    };
    use windows::Win32::{
        Foundation::{HWND, RECT},
        UI::WindowsAndMessaging::{
            EnumChildWindows, GetClassNameW, GetClientRect, GetGUIThreadInfo, GetWindowRect,
            GetWindowThreadProcessId, IsIconic, GUITHREADINFO,
        },
    };

    pub type Engine = tauri::DynRuntime;
    /// One page, as the engine's own thread sees it.
    pub(crate) type Core = tauri_runtime_cef::cef::Browser;
    pub(crate) type NewWindow = tauri::webview::NewWindowFeatures<tauri::EventLoopMessage, Engine>;
    pub(crate) type WebviewBuilder = tauri::webview::WebviewBuilder<Engine>;

    pub(crate) fn builder() -> tauri::Builder<Engine> {
        tauri::Builder::default().runtime(crate::cef::runtime())
    }

    pub(crate) fn version() -> String {
        extern "C" {
            fn cef_version_info(part: std::os::raw::c_int) -> std::os::raw::c_int;
        }
        // The four numbers of Chromium come after the four of CEF.
        [4, 5, 6, 7]
            .map(|part| unsafe { cef_version_info(part) }.to_string())
            .join(".")
    }

    /// Where a page begins. Who follows it is there before it is.
    pub(crate) fn first(url: &Url) -> WebviewUrl {
        WebviewUrl::External(url.clone())
    }

    pub(crate) fn add_child(
        window: &Window,
        builder: WebviewBuilder,
        at: impl Into<tauri::Position>,
        size: impl Into<tauri::Size>,
    ) -> tauri::Result<Webview> {
        let (position, size) = (at.into(), size.into());
        let page = window.add_child(builder.position(position).size(size))?;
        // Chromium's runtime takes these for the pixels of an ordinary screen.
        page.set_bounds(tauri::Rect { position, size })?;
        tell_size("after add_child", window, &page, Some(size));
        Ok(page)
    }

    /// Temporary: which size the interface child was given, against the window client.
    pub(crate) fn tell_size(
        when: &str,
        window: &Window,
        page: &Webview,
        asked: Option<tauri::Size>,
    ) {
        let inner = window.inner_size().ok();
        let mut client = RECT::default();
        let mut child = RECT::default();
        if let Ok(hwnd) = window.hwnd() {
            let parent = HWND(hwnd.0);
            let _ = unsafe { GetClientRect(parent, &mut client) };
            unsafe {
                let _ = EnumChildWindows(
                    Some(parent),
                    Some(find_chromium),
                    windows::Win32::Foundation::LPARAM((&mut child as *mut RECT) as isize),
                );
            }
        }
        let _ = page;
        eprintln!(
            "ui-size {when}: asked={asked:?} inner={inner:?} client={}x{} child={}x{}",
            client.right,
            client.bottom,
            child.right - child.left,
            child.bottom - child.top
        );
    }

    unsafe extern "system" fn find_chromium(
        hwnd: HWND,
        data: windows::Win32::Foundation::LPARAM,
    ) -> windows::core::BOOL {
        let mut name = [0u16; 32];
        let len = unsafe { GetClassNameW(hwnd, &mut name) };
        let class = String::from_utf16_lossy(&name[..len as usize]);
        if class == "Chrome_WidgetWin_1" {
            let rect = unsafe { &mut *(data.0 as *mut RECT) };
            let _ = unsafe { GetWindowRect(hwnd, rect) };
            return windows::core::BOOL(0);
        }
        windows::core::BOOL(1)
    }

    /// Chromium only takes a profile from inside the folder it was started with.
    pub(crate) fn profile(data: &Path, name: &str) -> PathBuf {
        data.join("chromium").join(name)
    }

    /// Opened already, before Chromium was started.
    pub(crate) fn private_ended(app: &AppHandle, id: uuid::Uuid) {
        let _ = tauri::Manager::run_on_main_thread(app, move || {
            tauri_runtime_cef::forget_incognito(id.as_bytes());
        });
    }

    pub(crate) fn users(_: PathBuf) -> std::io::Result<(Users, PathBuf)> {
        crate::cef::users()
    }

    pub(crate) fn with_host(
        w: &Webview,
        f: impl FnOnce(Option<HWND>) + Send + 'static,
    ) -> tauri::Result<()> {
        w.with_cef_webview(move |view| {
            let host = view.browser().host().map(|host| host.window_handle());
            f(host
                .map(|host| HWND(host.0.cast()))
                .filter(|host| !host.is_invalid()));
        })
    }

    pub(crate) fn has_moved(w: &Webview) {
        let _ = w.with_cef_webview(|view| {
            if let Some(host) = view.browser().host() {
                host.notify_move_or_resize_started();
            }
        });
    }

    /// Tauri starts the next one and leaves in the middle of its loop. Chromium is still at work
    /// then, and the process hangs at its end with the folder of the profiles in its hands.
    pub(crate) fn start_again(app: &AppHandle) -> ! {
        crate::cef::follow_me();
        app.exit(0);
        loop {
            std::thread::park();
        }
    }

    /// The runtime calls a window left as soon as the keys go to the page inside it.
    pub(crate) fn in_front(window: &Window) -> bool {
        let Ok(hwnd) = window.hwnd() else {
            return true;
        };
        let mut now = GUITHREADINFO {
            cbSize: size_of::<GUITHREADINFO>() as u32,
            ..Default::default()
        };
        // Windows can call one that is minimised the active one.
        let small = unsafe { IsIconic(hwnd) }.as_bool();
        let thread = unsafe { GetWindowThreadProcessId(hwnd, None) };
        !small && unsafe { GetGUIThreadInfo(thread, &mut now) }.is_ok() && now.hwndActive == hwnd
    }

    pub(crate) fn interface(
        builder: WebviewBuilder,
        app: &AppHandle,
        label: &str,
    ) -> WebviewBuilder {
        crate::cef::ui::prepare(builder, app, label)
    }
}
