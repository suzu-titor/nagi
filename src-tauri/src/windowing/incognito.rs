//! A private window never joins the project, session or tab transfer registries.
use super::*;
use std::path::{Path, PathBuf};
use uuid::Uuid;

#[derive(Default)]
pub(super) struct Session {
    profile: Option<Uuid>,
    windows: HashMap<String, Option<String>>,
}

impl Session {
    fn join(&mut self, label: String, url: Option<String>) {
        self.profile.get_or_insert_with(Uuid::new_v4);
        self.windows.insert(label, url);
    }

    fn for_window(&self, label: &str) -> Option<Uuid> {
        self.profile.filter(|_| self.windows.contains_key(label))
    }

    fn leave(&mut self, label: &str) -> Option<Uuid> {
        self.windows.remove(label)?;
        if self.windows.is_empty() {
            self.profile.take()
        } else {
            None
        }
    }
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

// WebView2 owns its empty profile scaffolding until its browser process finishes.
// A crash can skip this entirely. A new run never reuses the old directory.
fn discard(folder: PathBuf) {
    std::thread::spawn(move || {
        for _ in 0..30 {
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
        discard(directory(&app.state::<Store>().1, id));
    }
}

#[tauri::command(async)]
pub fn incognito_open(app: AppHandle, window: Window, url: Option<String>) -> Result<()> {
    let url = url
        .as_deref()
        .map(browser::web_url)
        .transpose()?
        .map(String::from);
    let all = app.state::<Windowing>();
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

#[tauri::command]
pub fn incognito_start(window: Window, all: tauri::State<'_, Windowing>) -> Result<Option<String>> {
    all.lock()
        .private
        .windows
        .get_mut(window.label())
        .map(Option::take)
        .ok_or_else(gone)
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
}
