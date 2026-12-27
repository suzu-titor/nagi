//! Separate from Browser::pages and all of its writers, readers and profile callbacks.
use super::*;
use crate::error::Result;
use crate::{
    shield,
    windowing::{
        incognito::{directory, profile},
        tell_window,
    },
};
use uuid::Uuid;
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows_core::{Interface, BOOL, PWSTR};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Action {
    Create,
    Navigate { url: String },
    Show { bounds: Bounds },
    Hide,
    Close,
    Focus,
    Back,
    Forward,
    Reload,
    Stop,
}

// The caller supplies only a number within its own window, never a webview label.
#[tauri::command(async)]
pub fn incognito_page(window: Window, id: u32, action: Action) -> Result<()> {
    let app = window.app_handle();
    let session = profile(app, window.label())?;
    let label = format!("private-{}-{id}", window.label());
    if matches!(action, Action::Create) {
        return create(&window, id, label, session);
    }
    let w = app.get_webview(&label).ok_or_else(missing)?;
    match action {
        Action::Create => unreachable!(),
        Action::Navigate { url } => w.navigate(web_url(&url)?)?,
        Action::Show { bounds } => {
            w.set_bounds(bounds.rect()?)?;
            w.show()?;
        }
        Action::Hide => w.hide()?,
        Action::Close => w.close()?,
        Action::Focus => w.set_focus()?,
        Action::Back => native::action(&w, native::Action::Back)?,
        Action::Forward => native::action(&w, native::Action::Forward)?,
        Action::Stop => native::action(&w, native::Action::Stop)?,
        Action::Reload => w.reload()?,
    }
    Ok(())
}

#[derive(Clone)]
struct Page {
    app: AppHandle,
    window: String,
    id: u32,
}

impl Page {
    fn tell(&self, change: Value) {
        tell_window(
            &self.app,
            &self.window,
            "incognito:page",
            json!({"id":self.id,"change":change}),
        );
    }
}

fn create(window: &Window, id: u32, label: String, session: Uuid) -> Result<()> {
    let app = window.app_handle();
    let page = Page {
        app: app.clone(),
        window: window.label().to_owned(),
        id,
    };
    let title_page = page.clone();
    let mut builder =
        WebviewBuilder::new(&label, WebviewUrl::External("about:blank".parse().unwrap()))
            .data_directory(directory(&app.state::<Store>().1, session))
            .profile_identifier(*session.as_bytes())
            .incognito(true)
            .focused(false)
            .scroll_bar_style(ScrollBarStyle::FluentOverlay)
            .on_navigation(|u| web_url(u.as_str()).is_ok())
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .on_document_title_changed(move |_, title| {
                title_page.tell(json!({"title":title.chars().take(512).collect::<String>()}));
            });
    if let Some(args) = pages_browser_args(app) {
        builder = builder.additional_browser_args(&args);
    }
    let w = window.add_child(
        builder,
        LogicalPosition::new(-100., -100.),
        LogicalSize::new(1., 1.),
    )?;
    w.hide()?;
    if native::dispatch(&w, move |controller, core| unsafe {
        install(controller, core, page, label, session)
    })
    .is_err()
    {
        let _ = w.close();
        return Err(AppError::Unavailable(
            "Private browsing is unavailable. Update WebView2 and try again.".into(),
        ));
    }
    Ok(())
}

// Dropped with the webview on its STA, including when the whole window closes.
struct Protection(AppHandle, String);
impl Drop for Protection {
    fn drop(&mut self) {
        shield::forget_in(&self.0, &self.1);
        shield::webview::forget_private(&self.1);
    }
}

unsafe fn install(
    controller: ICoreWebView2Controller,
    core: ICoreWebView2,
    page: Page,
    label: String,
    session: Uuid,
) -> windows_core::Result<()> {
    // Older engines can fall back to a default controller. Never navigate it.
    let profile = core.cast::<ICoreWebView2_13>()?.Profile()?;
    let mut enabled = BOOL::default();
    let mut name = PWSTR::null();
    profile.IsInPrivateModeEnabled(&mut enabled)?;
    profile.ProfileName(&mut name)?;
    let name = take_pwstr(name);
    if !enabled.as_bool() || !name.eq_ignore_ascii_case(&session.simple().to_string()) {
        return Err(windows_core::Error::from_hresult(
            windows::Win32::Foundation::E_ACCESSDENIED,
        ));
    }
    let settings = core.Settings()?;
    settings.SetIsWebMessageEnabled(false)?;
    settings.SetAreHostObjectsAllowed(false)?;
    let autofill = settings.cast::<ICoreWebView2Settings4>()?;
    autofill.SetIsPasswordAutosaveEnabled(false)?;
    autofill.SetIsGeneralAutofillEnabled(false)?;
    apply_reputation_check(&core, smart_screen_active(&page.app));
    scheme(&core, is_dark(&page.app))?;
    let prefs = page.app.state::<crate::prefs::PrefsState>().get();
    crate::site::apply_tracking_on_core(&core, prefs.privacy.tracking);
    // WebView2 handles downloads here. Nagi's download handler would save the URL.
    if let Ok(dir) = crate::downloads::resolve_download_dir(prefs.general.downloads.as_deref()) {
        profile.SetDefaultDownloadFolderPath(&windows_core::HSTRING::from(dir.as_os_str()))?;
    }
    let guard = Protection(page.app.clone(), label.clone());
    shield::webview::attach(&core, page.app.clone(), label)?;
    core.cast::<ICoreWebView2_18>()?
        .add_LaunchingExternalUriScheme(
            &LaunchingExternalUriSchemeEventHandler::create(Box::new(move |_, args| {
                let _keep = &guard;
                if let Some(a) = args {
                    a.SetCancel(true)?;
                }
                Ok(())
            })),
            &mut 0,
        )?;
    core.add_PermissionRequested(
        &PermissionRequestedEventHandler::create(Box::new(|_, args| {
            if let Some(a) = args {
                a.cast::<ICoreWebView2PermissionRequestedEventArgs3>()?
                    .SetSavesInProfile(false)?;
            }
            Ok(())
        })),
        &mut 0,
    )?;
    let popup = page.clone();
    core.add_NewWindowRequested(
        &NewWindowRequestedEventHandler::create(Box::new(move |sender, args| {
            let Some(a) = args else { return Ok(()) };
            a.SetHandled(true)?;
            let mut user = BOOL::default();
            a.IsUserInitiated(&mut user)?;
            if !user.as_bool() {
                return Ok(());
            }
            let mut uri = PWSTR::null();
            a.Uri(&mut uri)?;
            let Ok(url) = web_url(&take_pwstr(uri)) else {
                return Ok(());
            };
            if let Some(sender) = sender {
                sender.Source(&mut uri)?;
                if !popup
                    .app
                    .state::<shield::Shield>()
                    .stops_window(url.as_str(), &take_pwstr(uri))
                {
                    popup.tell(json!({"popup":url.as_str()}));
                }
            }
            Ok(())
        })),
        &mut 0,
    )?;
    let close = page.clone();
    core.add_WindowCloseRequested(
        &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
            close.tell(json!({"close":true}));
            Ok(())
        })),
        &mut 0,
    )?;
    let history = page.clone();
    core.add_HistoryChanged(
        &HistoryChangedEventHandler::create(Box::new(move |sender, _| {
            let Some(s) = sender else { return Ok(()) };
            let mut uri = PWSTR::null();
            s.Source(&mut uri)?;
            if let Ok(url) = web_url(&take_pwstr(uri)) {
                let (mut back, mut forward) = (BOOL::default(), BOOL::default());
                s.CanGoBack(&mut back)?;
                s.CanGoForward(&mut forward)?;
                history.tell(
                    json!({"url":url.as_str(),"back":back.as_bool(),"forward":forward.as_bool()}),
                );
            }
            Ok(())
        })),
        &mut 0,
    )?;
    let start = page.clone();
    core.add_NavigationStarting(
        &NavigationStartingEventHandler::create(Box::new(move |_, args| {
            if let Some(a) = args {
                let mut uri = PWSTR::null();
                a.Uri(&mut uri)?;
                if web_url(&take_pwstr(uri)).is_err() {
                    a.SetCancel(true)?;
                } else {
                    start.tell(json!({"loading":true}));
                }
            }
            Ok(())
        })),
        &mut 0,
    )?;
    let done = page.clone();
    core.add_NavigationCompleted(
        &NavigationCompletedEventHandler::create(Box::new(move |_, _| {
            done.tell(json!({"loading":false}));
            Ok(())
        })),
        &mut 0,
    )?;
    controller.add_AcceleratorKeyPressed(
        &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(a) = args else { return Ok(()) };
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
            if down(VK_LWIN) || down(VK_RWIN) || (down(VK_CONTROL) && down(VK_RMENU)) {
                return Ok(());
            }
            if let Some(combo) =
                crate::keys::combo_name(key, down(VK_CONTROL), down(VK_SHIFT), down(VK_MENU))
            {
                let keys = page.app.state::<crate::keys::Forwarded>();
                // Leave WebView2's own find and zoom controls in charge.
                if keys.has(&combo) && !keys.is_tool(&combo) {
                    a.SetHandled(true)?;
                    page.tell(json!({"combo":combo}));
                }
            }
            Ok(())
        })),
        &mut 0,
    )
}
