//! The pages of incognito windows. They share nothing with the other pages: not the profile, not
//! `Browser::pages`, and none of what writes to the database. What happens in one is told to its
//! own window and forgotten with it.
use super::*;
use crate::{
    error::Result,
    shield,
    windowing::{
        incognito::{directory, profile, window_of_page},
        tell_window,
    },
};
use uuid::Uuid;

#[cfg_attr(feature = "cef", path = "../cef/incognito.rs")]
mod view;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Action {
    /// Opens the page first when there is none yet.
    Navigate {
        url: String,
    },
    Show {
        bounds: Bounds,
    },
    Hide,
    Close,
    Focus,
    Back,
    Forward,
    Reload,
    Stop,
    Zoom {
        step: i32,
    },
    Find,
    /// A picture of the page, for while a menu lies over it. It is only ever in memory.
    Snapshot,
}

/// Does something with a page of the incognito window that asks, and with no other page.
#[tauri::command(async)]
pub fn incognito_page(window: Window, id: String, action: Action) -> Result<Option<String>> {
    let app = window.app_handle();
    let session = profile(app, window.label())?;
    if window_of_page(&id) != Some(window.label()) {
        return Err(missing());
    }
    let there = app.get_webview(&id);
    if let Action::Navigate { url } = &action {
        let url = web_url(url)?;
        let w = match there {
            Some(w) => w,
            None => {
                let w = create(&window, &id, session, &url)?;
                // Chromium's page is on its way already.
                if engine::CHROMIUM {
                    return Ok(None);
                }
                w
            }
        };
        w.navigate(url)?;
        return Ok(None);
    }
    let w = there.ok_or_else(missing)?;
    match action {
        Action::Navigate { .. } => {}
        Action::Show { bounds } => {
            w.set_bounds(bounds.rect()?)?;
            w.show()?;
            crate::frame::fit_corners(app, &id);
        }
        Action::Hide => {
            crate::frame::drop_corners(app, &id);
            w.hide()?;
        }
        Action::Close => {
            crate::frame::drop_corners(app, &id);
            w.close()?;
        }
        Action::Focus => w.set_focus()?,
        Action::Back => native::action(&w, native::Action::Back)?,
        Action::Forward => native::action(&w, native::Action::Forward)?,
        Action::Stop => native::action(&w, native::Action::Stop)?,
        Action::Reload => w.reload()?,
        Action::Zoom { step } => view::zoom(&w, step)?,
        Action::Find => native::open_find(&w)?,
        Action::Snapshot => return native::snapshot(&w),
    }
    Ok(None)
}

/// The theme changed. All incognito pages have one profile, so telling one is enough.
pub(super) fn set_dark(app: &AppHandle, dark: bool) {
    let mut pages = app.webviews().into_iter();
    if let Some((_, w)) = pages.find(|(label, _)| window_of_page(label).is_some()) {
        let _ = native::set_dark(&w, dark);
    }
}

fn usual_zoom(app: &AppHandle) -> f64 {
    let prefs = app.state::<crate::prefs::PrefsState>().get();
    f64::from(prefs.page_zoom) / 100.0
}

/// A page, as its window knows it.
#[derive(Clone)]
struct Page {
    app: AppHandle,
    window: String,
    id: String,
}

impl Page {
    fn tell(&self, change: Value) {
        let what = json!({ "id": self.id, "change": change });
        tell_window(&self.app, &self.window, "incognito:page", what);
    }
}

/// What Mist knows of a page. Goes with the webview, also when the whole window closes.
struct Watched(Page);
impl Drop for Watched {
    fn drop(&mut self) {
        shield::forget_in(&self.0.app, &self.0.id);
        #[cfg(not(feature = "cef"))]
        shield::webview::forget_private(&self.0.id);
    }
}

fn create(window: &Window, id: &str, session: Uuid, url: &Url) -> Result<Webview> {
    let app = window.app_handle();
    let page = Page {
        app: app.clone(),
        window: window.label().to_owned(),
        id: id.to_owned(),
    };
    let titled = page.clone();
    let mut builder = WebviewBuilder::new(id, engine::first(url))
        .data_directory(directory(&app.state::<Store>().1, session))
        .profile_identifier(*session.as_bytes())
        .incognito(true)
        .focused(false)
        .scroll_bar_style(ScrollBarStyle::FluentOverlay)
        .on_navigation(|u| web_url(u.as_str()).is_ok())
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .initialization_script(PAGE_INIT)
        .on_document_title_changed(move |_, title| {
            if crate::engine::is_placeholder_title(&title) {
                return;
            }
            let title: String = title.chars().take(512).collect();
            titled.tell(json!({ "title": title }));
        });
    if let Some(args) = pages_browser_args(app) {
        builder = builder.additional_browser_args(&args);
    }
    let w = engine::add_child(
        window,
        view::prepare(builder, &page),
        LogicalPosition::new(-100., -100.),
        LogicalSize::new(1., 1.),
    )?;
    w.hide()?;
    let ready = view::begin(&w, page, session);
    if ready.is_err() {
        // Better no page than one that is not private.
        let _ = w.close();
        return Err(AppError::Unavailable(
            "Private browsing is not available here. Windows Update installs a newer WebView2."
                .into(),
        ));
    }
    Ok(w)
}
