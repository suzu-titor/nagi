//! Who keeps the person's passwords: Nagi, through the browser engine's own store, or a
//! password manager they already use. A manager is its maker's own extension, taken from the
//! Chrome Web Store unchanged. It is used only if it carries the signature its name stands for.
//! Nagi itself never sees a password.
mod crx;
#[cfg(windows)]
mod native;

use crate::{
    error::{AppError, Result},
    prefs::PrefsState,
    store::Store,
};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::Duration,
};
use tauri::{AppHandle, Manager, State, Window};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Keeper {
    /// Something outside Nagi, or nothing. Nagi never offers to save a password.
    #[default]
    None,
    Nagi,
    Bitwarden,
    OnePassword,
    ProtonPass,
}

/// An extension that was seen to work in this engine: it starts, opens and reaches the fields.
pub struct PasswordManager {
    pub keeper: Keeper,
    pub name: &'static str,
    /// Its name in the store, which is made from the key it must be signed with.
    pub id: &'static str,
    /// The page a browser shows when its button is pressed.
    #[cfg_attr(not(windows), allow(dead_code))]
    popup: &'static str,
    /// The page it wants instead while it has set itself no popup, which is until someone has
    /// signed in. Not every manager does that.
    #[cfg_attr(not(windows), allow(dead_code))]
    start: Option<&'static str>,
}
const MANAGERS: &[PasswordManager] = &[
    PasswordManager {
        keeper: Keeper::Bitwarden,
        name: "Bitwarden",
        id: "nngceckbapebfimnlniiiahkandclblb",
        popup: "popup/index.html",
        start: None,
    },
    PasswordManager {
        keeper: Keeper::OnePassword,
        name: "1Password",
        id: "aeblfdkhhhdcdjpifhhbdiojplfjncoa",
        popup: "popup/index.html",
        start: Some("app/app.html#/page/welcome"),
    },
    PasswordManager {
        keeper: Keeper::ProtonPass,
        name: "Proton Pass",
        id: "ghmbeldphafepmbegfdlkpapadhbakde",
        popup: "popup.html",
        start: None,
    },
];

impl Keeper {
    pub fn parse(text: Option<&str>) -> Self {
        match text {
            Some("nagi") => Self::Nagi,
            Some("bitwarden") => Self::Bitwarden,
            Some("onepassword") => Self::OnePassword,
            Some("protonpass") => Self::ProtonPass,
            _ => Self::None,
        }
    }
    pub fn manager(self) -> Option<&'static PasswordManager> {
        MANAGERS.iter().find(|m| m.keeper == self)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "stage", rename_all = "camelCase")]
pub enum Stage {
    /// No manager is chosen, or nothing is known of it yet.
    Idle,
    Fetching {
        percent: u8,
    },
    /// On this computer and checked. It joins the browser at the first page.
    Here {
        version: String,
    },
    Failed {
        why: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PasswordsStatus {
    pub keeper: Keeper,
    #[serde(flatten)]
    pub stage: Stage,
}

struct Now {
    keeper: Keeper,
    stage: Stage,
    /// Counts the choices, so that a download for an earlier one is dropped.
    turn: u32,
}
pub struct Passwords(Mutex<Now>);

impl Default for Passwords {
    fn default() -> Self {
        Self(Mutex::new(Now {
            keeper: Keeper::None,
            stage: Stage::Idle,
            turn: 0,
        }))
    }
}
impl Passwords {
    fn lock(&self) -> MutexGuard<'_, Now> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
    fn status(&self) -> PasswordsStatus {
        let now = self.lock();
        PasswordsStatus {
            keeper: now.keeper,
            stage: now.stage.clone(),
        }
    }
}

/// Where the managers live. Beside the profile, never in it: the engine reads them from here.
fn shelf(app: &AppHandle) -> PathBuf {
    app.state::<Store>().1.join("extensions")
}

fn number(version: &str) -> Option<Vec<u32>> {
    let parts: Option<Vec<u32>> = version.split('.').map(|p| p.parse().ok()).collect();
    parts.filter(|p| (1..=4).contains(&p.len()))
}

/// The newest whole copy of a manager on the shelf. A download that stopped halfway has
/// another name, so whatever is found here was checked before it was put here.
fn newest(shelf: &Path, id: &str) -> Option<(String, PathBuf)> {
    let kept = std::fs::read_dir(shelf.join(id)).ok()?;
    kept.flatten()
        .filter_map(|e| {
            let version = e.file_name().into_string().ok()?;
            let order = number(&version)?;
            e.path()
                .join("manifest.json")
                .is_file()
                .then_some((order, version, e.path()))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, version, path)| (version, path))
}

/// The folder the engine should load now, if a manager is chosen and here.
pub fn folder(app: &AppHandle) -> Option<(&'static PasswordManager, PathBuf)> {
    let manager = app.state::<Passwords>().lock().keeper.manager()?;
    // The welcome is still on screen, and a manager opens a window of its own when it arrives.
    if !app.state::<PrefsState>().get().welcomed {
        return None;
    }
    newest(&shelf(app), manager.id).map(|(_, path)| (manager, path))
}

/// Whether another password manager than Nagi itself is chosen.
pub fn has_manager(app: &AppHandle) -> bool {
    let passwords = app.state::<Passwords>();
    let chosen = passwords.lock().keeper.manager();
    chosen.is_some()
}

fn tell(app: &AppHandle, turn: u32, stage: Stage) -> bool {
    let passwords = app.state::<Passwords>();
    {
        let mut now = passwords.lock();
        if now.turn != turn {
            return false;
        }
        now.stage = stage;
    }
    crate::windowing::tell(app, "passwords:changed", passwords.status());
    true
}

/// Follows the choice: at the start, when it changes, and when the welcome ends.
pub fn follow(app: &AppHandle, keeper: Keeper) {
    let passwords = app.state::<Passwords>();
    let turn = {
        let mut now = passwords.lock();
        let same = now.keeper == keeper && !matches!(now.stage, Stage::Idle | Stage::Failed { .. });
        if same {
            drop(now);
            return join(app);
        }
        now.keeper = keeper;
        now.turn += 1;
        now.turn
    };
    join(app);
    let Some(manager) = keeper.manager() else {
        tell(app, turn, Stage::Idle);
        #[cfg(windows)]
        native::follow(app);
        return;
    };
    let shelf = shelf(app);
    let here = newest(&shelf, manager.id);
    if let Some((version, _)) = &here {
        tell(
            app,
            turn,
            Stage::Here {
                version: version.clone(),
            },
        );
        if !stale(&shelf.join(manager.id)) {
            return;
        }
    } else {
        tell(app, turn, Stage::Fetching { percent: 0 });
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let known = here.as_ref().map(|(version, _)| version.as_str());
        let told = std::sync::atomic::AtomicU8::new(0);
        let progress = |percent: u8| {
            // The one that is here goes on working while a newer one comes.
            if known.is_none()
                && told.swap(percent, std::sync::atomic::Ordering::Relaxed) != percent
            {
                return tell(&app, turn, Stage::Fetching { percent });
            }
            app.state::<Passwords>().lock().turn == turn
        };
        let got = crx::fetch(&shelf, manager.id, known, &progress).await;
        match got {
            Ok(Some(version)) => {
                // One that is in use already goes on until the next start: pages that are open
                // would lose it.
                if tell(&app, turn, Stage::Here { version }) && known.is_none() {
                    join(&app);
                }
            }
            Ok(None) => {}
            Err(e) if known.is_none() => {
                tell(&app, turn, Stage::Failed { why: e.to_string() });
            }
            Err(_) => {}
        }
    });
}

const DAY: Duration = Duration::from_secs(24 * 3600);

/// Whether the store was last asked more than a day ago.
fn stale(home: &Path) -> bool {
    std::fs::metadata(home.join(crx::ASKED))
        .and_then(|m| m.modified())
        .ok()
        .and_then(|at| at.elapsed().ok())
        .is_none_or(|age| age > DAY)
}

/// Hands the choice to the pages that are open. The first page of a run is told as it is made.
fn join(app: &AppHandle) {
    #[cfg(windows)]
    {
        let app = app.clone();
        std::thread::spawn(move || {
            let handle = app.clone();
            let _ = crate::browser::with_live_pages_core(&app, move |core| {
                native::apply(core, &handle);
                native::follow(&handle);
                Ok(())
            });
        });
    }
    #[cfg(not(windows))]
    let _ = app;
}

/// Beside a manager's copies: which of them the browser was last given.
#[cfg_attr(not(windows), allow(dead_code))]
const IN_USE: &str = "in-use";

#[cfg_attr(not(windows), allow(dead_code))]
fn is_in(copy: &Path) -> bool {
    let (Some(home), Some(version)) = (copy.parent(), copy.file_name()) else {
        return false;
    };
    std::fs::read_to_string(home.join(IN_USE)).is_ok_and(|kept| version == kept.as_str())
}

#[cfg_attr(not(windows), allow(dead_code))]
fn put_in(copy: &Path) {
    if let (Some(home), Some(version)) = (copy.parent(), copy.file_name()) {
        let _ = std::fs::write(home.join(IN_USE), version.to_string_lossy().as_bytes());
    }
}

/// The browser is given the chosen manager again, whatever it was given before.
#[cfg_attr(not(windows), allow(dead_code))]
fn take_out(app: &AppHandle) {
    if let Some((manager, _)) = folder(app) {
        let _ = std::fs::remove_file(shelf(app).join(manager.id).join(IN_USE));
    }
}

#[cfg(windows)]
pub use native::apply;

#[tauri::command]
pub fn passwords_status(passwords: State<'_, Passwords>) -> PasswordsStatus {
    passwords.status()
}

/// Tries a download that failed again.
#[tauri::command(async)]
pub fn passwords_retry(app: AppHandle) -> PasswordsStatus {
    let keeper = app.state::<Passwords>().lock().keeper;
    follow(&app, keeper);
    app.state::<Passwords>().status()
}

/// Where the manager's page stands in its sheet, in pixels from the corner of the window.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Place {
    #[cfg_attr(not(windows), allow(dead_code))]
    x: i32,
    #[cfg_attr(not(windows), allow(dead_code))]
    y: i32,
    #[cfg_attr(not(windows), allow(dead_code))]
    width: u32,
    #[cfg_attr(not(windows), allow(dead_code))]
    height: u32,
}

/// Opens the chosen manager's page where the interface has made room for it. Answers with its
/// name, for its corners.
#[tauri::command(async)]
pub fn passwords_open(window: Window, place: Place) -> Result<String> {
    let (manager, _) = folder(window.app_handle()).ok_or_else(|| {
        AppError::Unavailable("Your password manager is not here yet. Try again shortly.".into())
    })?;
    #[cfg(windows)]
    return native::open(&window, manager, place);
    #[cfg(not(windows))]
    {
        let _ = place;
        Err(AppError::Unavailable(manager.name.into()))
    }
}

#[tauri::command(async)]
pub fn passwords_place(app: AppHandle, place: Place) -> Result<()> {
    #[cfg(windows)]
    return native::place(&app, place);
    #[cfg(not(windows))]
    {
        let _ = (app, place);
        Ok(())
    }
}

#[tauri::command(async)]
pub fn passwords_close(app: AppHandle) {
    #[cfg(windows)]
    native::close(&app);
    #[cfg(not(windows))]
    let _ = app;
}

/// Makes the manager's page ready and hidden, so the sheet can open at once.
#[tauri::command(async)]
pub fn passwords_prepare(app: AppHandle) -> Result<()> {
    #[cfg(windows)]
    return native::prepare(&app);
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(())
    }
}

/// Wakes the manager's background when the pointer rests on its button.
#[tauri::command(async)]
pub fn passwords_wake(app: AppHandle) {
    #[cfg(windows)]
    native::wake(&app);
    #[cfg(not(windows))]
    let _ = app;
}

/// Forgets every password Nagi saved. Those of a manager are not Nagi's to forget.
#[tauri::command(async)]
pub fn passwords_forget(app: AppHandle) -> Result<()> {
    #[cfg(windows)]
    return native::forget(&app);
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_choice_that_is_not_known_keeps_nothing() {
        assert_eq!(Keeper::parse(Some("bitwarden")), Keeper::Bitwarden);
        assert_eq!(Keeper::parse(Some("nagi")), Keeper::Nagi);
        for other in [None, Some(""), Some("lastpass"), Some("Bitwarden")] {
            assert_eq!(Keeper::parse(other), Keeper::None);
        }
        assert!(Keeper::Nagi.manager().is_none());
        // Every manager is written the same in the settings, the status and here.
        for manager in MANAGERS {
            let word = serde_json::to_value(manager.keeper).unwrap();
            assert_eq!(Keeper::parse(word.as_str()), manager.keeper);
        }
        assert_eq!(Keeper::ProtonPass.manager().unwrap().name, "Proton Pass");
    }

    #[test]
    fn the_newest_whole_copy_is_the_one_used() {
        let dir = tempfile::tempdir().unwrap();
        assert!(newest(dir.path(), "a").is_none());
        for name in ["2026.9.0", "2026.11.2", "2026.12.0", ".new-1", "notes"] {
            std::fs::create_dir_all(dir.path().join("a").join(name)).unwrap();
        }
        for whole in ["2026.9.0", "2026.11.2", ".new-1", "notes"] {
            std::fs::write(dir.path().join("a").join(whole).join("manifest.json"), "{}").unwrap();
        }
        // 2026.12.0 has no manifest, and the others are not versions.
        assert_eq!(newest(dir.path(), "a").unwrap().0, "2026.11.2");
    }

    #[test]
    fn the_same_copy_is_put_in_once_and_a_newer_one_again() {
        let dir = tempfile::tempdir().unwrap();
        let (old, new) = (dir.path().join("8.1"), dir.path().join("8.2"));
        assert!(!is_in(&old));
        put_in(&old);
        assert!(is_in(&old));
        assert!(!is_in(&new));
        put_in(&new);
        assert!(is_in(&new));
        assert!(!is_in(&old));
    }

    #[test]
    fn the_status_reads_as_the_interface_expects() {
        let status = |stage| {
            serde_json::to_value(PasswordsStatus {
                keeper: Keeper::ProtonPass,
                stage,
            })
            .unwrap()
        };
        assert_eq!(
            status(Stage::Fetching { percent: 40 }),
            serde_json::json!({"keeper": "protonpass", "stage": "fetching", "percent": 40})
        );
        assert_eq!(
            status(Stage::Idle),
            serde_json::json!({"keeper": "protonpass", "stage": "idle"})
        );
    }
}
