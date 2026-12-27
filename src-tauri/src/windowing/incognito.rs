//! Incognito windows. They are kept apart from `Inner::open`, so nothing that saves a session,
//! moves a tab or lists windows ever comes across one.
use super::*;
use std::path::{Path, PathBuf};
use uuid::Uuid;

#[derive(Default)]
pub(super) struct Session {
    profile: Option<Uuid>,
    /// The newest is last. What each is to open first waits until its interface asks.
    windows: Vec<(String, Option<Vec<String>>)>,
}

impl Session {
    fn join(&mut self, label: String, url: Option<String>) {
        self.profile.get_or_insert_with(Uuid::new_v4);
        self.windows.push((label, Some(url.into_iter().collect())));
    }

    fn for_window(&self, label: &str) -> Option<Uuid> {
        self.profile
            .filter(|_| self.windows.iter().any(|(own, _)| own == label))
    }

    fn leave(&mut self, label: &str) -> Option<Uuid> {
        let at = self.windows.iter().position(|(own, _)| own == label)?;
        self.windows.remove(at);
        if self.windows.is_empty() {
            self.profile.take()
        } else {
            None
        }
    }
}

/// The window a private page is in. Its name says so: "private-win-2-7" is in "win-2".
/// Tabs and apps are named by an id, which never begins like this.
pub(crate) fn window_of_page(page: &str) -> Option<&str> {
    let (window, n) = page.strip_prefix("private-")?.rsplit_once('-')?;
    (window.starts_with("win-") && !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        .then_some(window)
}

pub(crate) fn profile(app: &AppHandle, label: &str) -> Result<Uuid> {
    app.state::<Windowing>()
        .lock()
        .private
        .for_window(label)
        .ok_or_else(gone)
}

pub(crate) fn directory(data: &Path, id: Uuid) -> PathBuf {
    data.join("incognito").join(id.simple().to_string())
}

// WebView2 holds on to its folder until its browser process has ended, which on a busy computer
// takes a while. What a crash or a quick exit leaves behind goes at the next start.
fn discard(folder: PathBuf) {
    std::thread::spawn(move || {
        for _ in 0..240 {
            if !folder.exists() || std::fs::remove_dir_all(&folder).is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    });
}

pub(crate) fn discard_old(data: &Path) {
    let root = data.join("incognito");
    if !root
        .symlink_metadata()
        .is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink())
    {
        return;
    }
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|s| Uuid::parse_str(s).ok()) else {
            continue;
        };
        if entry.path() == directory(data, id) && entry.file_type().is_ok_and(|t| t.is_dir()) {
            discard(entry.path());
        }
    }
}

pub(super) fn closed(app: &AppHandle, label: &str) {
    let ended = app.state::<Windowing>().lock().private.leave(label);
    if let Some(id) = ended {
        engine::private_ended(app, id);
        discard(directory(&app.state::<Store>().1, id));
    }
}

/// Opens an incognito window, or a link in the one there is.
#[tauri::command(async)]
pub fn incognito_open(app: AppHandle, window: Window, url: Option<String>) -> Result<()> {
    let url = url
        .as_deref()
        .map(browser::web_url)
        .transpose()?
        .map(String::from);
    let all = app.state::<Windowing>();
    if let Some(url) = &url {
        let there = all.lock().private.windows.last_mut().map(|(label, first)| {
            let ready = first.is_none();
            if let Some(first) = first {
                first.push(url.clone());
            }
            (label.clone(), ready)
        });
        if let Some((label, ready)) = there {
            if ready {
                tell_window(&app, &label, "incognito:open", url);
            }
            if let Some(there) = app.get_window(&label).filter(|_| ready) {
                there.unminimize()?;
                there.set_focus()?;
            }
            return Ok(());
        }
    }
    let n = all.count();
    let label = format!("win-{n}");
    let from = inside(&window)?;
    let step = (40.0 * window.scale_factor()?) as i32;
    let at = (
        (from.left + from.right) / 2 + step,
        (from.top + from.bottom) / 2 + step,
    );
    let (room, scale) = screen_at(&app, at).ok_or_else(gone)?;
    let size = ((1080.0 * scale) as i32, (750.0 * scale) as i32);
    let area = landing(&What::Mode { mode: Mode::Browse }, at, size, scale, room);
    {
        let mut inner = all.lock();
        if inner.private.windows.len() >= MOST {
            return Err(AppError::Invalid(
                "Close an incognito window before opening another.".into(),
            ));
        }
        inner.private.join(label.clone(), url);
    }
    if let Err(e) = build(&app, &label, area, n, true) {
        closed(&app, &label);
        if let Some(window) = app.get_window(&label) {
            let _ = window.destroy();
        }
        return Err(e);
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Start {
    window: String,
    open: Vec<String>,
}

/// What the interface of an incognito window opens first. From now on it is told of the rest.
#[tauri::command]
pub fn incognito_start(window: Window, all: tauri::State<'_, Windowing>) -> Result<Start> {
    let mut inner = all.lock();
    let mut windows = inner.private.windows.iter_mut();
    let (_, first) = windows
        .find(|(label, _)| label == window.label())
        .ok_or_else(gone)?;
    Ok(Start {
        window: window.label().to_owned(),
        open: first.take().unwrap_or_default(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_live_private_windows_share_the_profile() {
        let mut session = Session::default();
        session.join("win-1".into(), None);
        let first = session.for_window("win-1").unwrap();
        session.join("win-2".into(), None);
        assert_eq!(session.for_window("win-2"), Some(first));
        assert_eq!(session.for_window("main"), None);
        assert_eq!(session.for_window("win-3"), None);
        assert_eq!(session.leave("win-1"), None);
        assert_eq!(session.for_window("win-1"), None);
        assert_eq!(session.leave("win-2"), Some(first));
        session.join("win-3".into(), None);
        assert_ne!(session.for_window("win-3").unwrap(), first);
    }

    #[test]
    fn a_private_page_belongs_to_the_window_in_its_name() {
        assert_eq!(window_of_page("private-win-2-17"), Some("win-2"));
        for other in [
            "private-win-2",
            "private-win-2-",
            "private-main-1",
            "win-2-1",
            "6f9c1d0e-0000-4000-8000-000000000001",
        ] {
            assert_eq!(window_of_page(other), None, "{other}");
        }
    }

    #[test]
    fn only_folders_nagi_named_are_thrown_away() {
        let data = tempfile::tempdir().unwrap();
        let old = directory(data.path(), Uuid::new_v4());
        let other = data.path().join("incognito").join("notes");
        std::fs::create_dir_all(old.join("EBWebView")).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        discard_old(data.path());
        let end = Instant::now() + Duration::from_secs(5);
        while old.exists() && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(!old.exists());
        assert!(other.exists());
    }
}
