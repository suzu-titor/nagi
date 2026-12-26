//! One registry for the installation. Only generated directory names are usable.
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

const FIRST: &str = "first";
const SWITCH: &str = "NAGI_SWITCH_TO";
const HANDOFF: &str = "NAGI_PENDING_LINKS";

// Tauri replays process arguments on restart. Only forward links that have
// not already been delivered to the outgoing user.
pub fn launch_urls() -> Vec<String> {
    let pending = std::env::var(HANDOFF);
    std::env::remove_var(HANDOFF);
    match pending {
        Ok(json) => crate::prefs::parse_launch_urls(
            std::iter::once(String::new())
                .chain(serde_json::from_str::<Vec<String>>(&json).unwrap_or_default()),
        ),
        Err(_) => crate::prefs::parse_launch_urls(std::env::args()),
    }
}

pub struct Links(Mutex<Option<Vec<String>>>);
impl Links {
    pub fn new() -> Self {
        Self(Mutex::new(Some(Vec::new())))
    }
    pub fn receive(&self, app: &AppHandle, urls: Vec<String>) {
        if let Some(queue) = self.0.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            queue.extend(urls);
            return;
        }
        for url in urls {
            let _ = app.emit_to(
                crate::UI_WEBVIEW,
                "app:open-url",
                serde_json::json!({"url":url}),
            );
        }
    }
    pub fn ready(&self, app: &AppHandle) {
        let urls = self
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
            .unwrap_or_default();
        self.receive(app, urls);
    }
    fn handoff(&self, app: &AppHandle) {
        let pending = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let mut urls = Vec::new();
        if let Some(queue) = pending.as_ref() {
            urls = app.state::<crate::prefs::PrefsState>().launch_urls();
            urls.extend_from_slice(queue);
        }
        std::env::set_var(HANDOFF, serde_json::to_string(&urls).unwrap_or_default());
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct User {
    id: String,
    name: String,
    symbol: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct List {
    users: Vec<User>,
    current: String,
    ask: bool,
    #[serde(skip_deserializing)]
    repaired: bool,
    #[serde(skip_deserializing)]
    choose: bool,
}

pub struct Users {
    root: PathBuf,
    list: Mutex<List>,
    _lock: fs::File,
}

fn valid(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|u| u.get_version_num() == 4 && u.to_string() == id)
}

fn plain_dir(path: &Path) -> io::Result<bool> {
    let meta = fs::symlink_metadata(path)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Ok(false);
        }
    }
    Ok(meta.is_dir())
}

fn folder(root: &Path, id: &str) -> io::Result<PathBuf> {
    if id == FIRST {
        return Ok(root.into());
    }
    let parent = root.join("users");
    if valid(id) && plain_dir(&parent)? && plain_dir(&parent.join(id))? {
        return Ok(parent.join(id));
    }
    Err(io::Error::other("User folder unavailable"))
}

fn write(root: &Path, list: &List) -> io::Result<()> {
    use io::Write;
    let tmp = root.join(format!("{}.tmp", Uuid::new_v4()));
    let mut file = fs::File::create_new(&tmp)?;
    file.write_all(&serde_json::to_vec_pretty(list)?)?;
    file.sync_all()?;
    drop(file);
    fs::rename(tmp, root.join("users.json"))
}

impl Users {
    pub fn open(root: PathBuf) -> io::Result<(Self, PathBuf)> {
        fs::create_dir_all(&root)?;
        let lock = fs::File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(root.join("users.lock"))?;
        // A restart can reach setup while the old process is still exiting.
        for _ in 0..100 {
            if lock.try_lock().is_ok() {
                return Self::load(root, lock);
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        Err(io::Error::other("Nagi is already using this folder"))
    }

    fn load(root: PathBuf, lock: fs::File) -> io::Result<(Self, PathBuf)> {
        let parent = root.join("users");
        fs::create_dir_all(&parent)?;
        if !plain_dir(&parent)? {
            return Err(io::Error::other("Invalid users folder"));
        }
        let path = root.join("users.json");
        let saved = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice::<List>(&bytes).ok(),
            Err(e) if e.kind() == io::ErrorKind::NotFound => None,
            Err(e) => return Err(e),
        };
        let mut list = saved.unwrap_or(List {
            users: vec![User {
                id: FIRST.into(),
                name: "Me".into(),
                symbol: "●".into(),
            }],
            current: FIRST.into(),
            ask: false,
            repaired: path.try_exists()?,
            choose: false,
        });
        let mut ids = std::collections::HashSet::new();
        list.users.retain(|u| {
            let keep = folder(&root, &u.id).is_ok()
                && !u.name.trim().is_empty()
                && ids.insert(u.id.clone());
            list.repaired |= !keep;
            keep
        });
        if !ids.contains(FIRST) {
            list.users.insert(
                0,
                User {
                    id: FIRST.into(),
                    name: "Me".into(),
                    symbol: "●".into(),
                },
            );
            list.repaired = true;
        }
        for entry in fs::read_dir(parent)? {
            let entry = entry?;
            let id = entry.file_name().to_string_lossy().into_owned();
            if valid(&id) && plain_dir(&entry.path())? && !ids.contains(&id) {
                list.users.push(User {
                    name: format!("Recovered {}", &id[..8]),
                    id,
                    symbol: "◇".into(),
                });
                list.repaired = true;
            }
        }
        if !list.users.iter().any(|u| u.id == list.current) {
            list.current = FIRST.into();
            list.repaired = true;
        }
        let data = folder(&root, &list.current)?;
        list.choose = list.ask && std::env::var(SWITCH).as_ref() != Ok(&list.current);
        std::env::remove_var(SWITCH);
        if list.repaired || !path.exists() {
            write(&root, &list)?
        }
        Ok((
            Self {
                root,
                list: Mutex::new(list),
                _lock: lock,
            },
            data,
        ))
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Action {
    List,
    Ask {
        on: bool,
    },
    Save {
        id: Option<String>,
        name: String,
        symbol: String,
    },
    Delete {
        id: String,
    },
    Switch {
        id: String,
        stop: bool,
    },
}

#[cfg(windows)]
fn recycle(path: &Path) -> bool {
    use windows::Win32::{System::Com::*, UI::Shell::*};
    use windows_core::HSTRING;
    unsafe {
        if CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_err() {
            return false;
        }
        let result = (|| -> windows_core::Result<bool> {
            let op: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)?;
            let item: IShellItem =
                SHCreateItemFromParsingName(&HSTRING::from(path.as_os_str()), None)?;
            op.SetOperationFlags(
                FOFX_RECYCLEONDELETE
                    | FOF_ALLOWUNDO
                    | FOF_SILENT
                    | FOF_NOERRORUI
                    | FOF_NOCONFIRMATION
                    | FOF_WANTNUKEWARNING,
            )?;
            op.DeleteItem(&item, None)?;
            op.PerformOperations()?;
            Ok(!op.GetAnyOperationsAborted()?.as_bool())
        })();
        CoUninitialize();
        result.unwrap_or(false)
    }
}
#[cfg(not(windows))]
fn recycle(_path: &Path) -> bool {
    false
}

#[tauri::command(async)]
pub fn user_change(
    app: AppHandle,
    state: State<'_, Users>,
    store: State<'_, crate::Store>,
    action: Action,
) -> Result<List, &'static str> {
    let mut live = state.list.lock().unwrap_or_else(|e| e.into_inner());
    let mut next = live.clone();
    let root = &state.root;
    let failed = "Could not save users. Check the data folder and try again.";
    let missing = "This user is unavailable. Restart Nagi to refresh the list.";
    let mut restart = false;
    match action {
        Action::List => {
            if live.choose {
                crate::frame::reveal(&app);
            }
            live.repaired = false;
            live.choose = false;
            return Ok(next);
        }
        Action::Ask { on } => next.ask = on,
        Action::Save { id, name, symbol } => {
            let name = name.trim();
            if name.is_empty()
                || name.chars().count() > 40
                || name.chars().any(char::is_control)
                || !["●", "◇", "✳", "▲", "✦", "☾"].contains(&symbol.as_str())
            {
                return Err("Choose a symbol and a name of up to 40 characters.");
            }
            if next
                .users
                .iter()
                .any(|u| Some(&u.id) != id.as_ref() && u.name.to_lowercase() == name.to_lowercase())
            {
                return Err("That name is in use. Choose a different name.");
            }
            if let Some(id) = id {
                let u = next.users.iter_mut().find(|u| u.id == id).ok_or(missing)?;
                u.name = name.into();
                u.symbol = symbol;
            } else {
                let parent = root.join("users");
                if !plain_dir(&parent).unwrap_or(false) {
                    return Err(failed);
                }
                let id = Uuid::new_v4().to_string();
                fs::create_dir(parent.join(&id)).map_err(|_| failed)?;
                next.users.push(User {
                    id,
                    name: name.into(),
                    symbol,
                });
            }
        }
        Action::Delete { id } => {
            if id == FIRST || id == live.current || !live.users.iter().any(|u| u.id == id) {
                return Err(missing);
            }
            let path = folder(root, &id).map_err(|_| missing)?;
            if !recycle(&path) || path.try_exists().unwrap_or(true) {
                return Err("Could not move this user to the Recycle Bin. Close any open files and try again.");
            }
            next.users.retain(|u| u.id != id);
        }
        Action::Switch { id, stop } => {
            if id == live.current || !live.users.iter().any(|u| u.id == id) {
                return Err(missing);
            }
            folder(root, &id).map_err(|_| missing)?;
            const BUSY:&str="SELECT EXISTS(SELECT 1 FROM agent_runs WHERE state IN ('queued','running','waiting'))
                OR EXISTS(SELECT 1 FROM downloads WHERE state IN ('in_progress','paused'))";
            if !stop
                && store
                    .conn()
                    .query_row(BUSY, [], |row| row.get::<_, bool>(0))
                    .map_err(|_| failed)?
            {
                return Err("busy");
            }
            next.current = id;
            restart = true;
        }
    }
    write(root, &next).map_err(|_| failed)?;
    if restart {
        app.state::<Links>().handoff(&app);
        std::env::set_var(SWITCH, &next.current);
        crate::app_restart(app);
    }
    *live = next.clone();
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_canonical_generated_ids() {
        let id = Uuid::new_v4().to_string();
        assert!(valid(&id));
        for wrong in [
            "first",
            "..",
            "../users",
            "C:/",
            "",
            &id.to_uppercase(),
            &id.replace('-', ""),
            &Uuid::nil().to_string(),
        ] {
            assert!(!valid(wrong));
        }
    }
    #[test]
    fn recovers_every_folder_and_preserves_the_original() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join("nagi.db"), "original").unwrap();
        let (users, data) = Users::open(root.into()).unwrap();
        assert_eq!(data, root);
        assert!(!users.list.lock().unwrap().repaired);
        drop(users);
        let id = Uuid::new_v4().to_string();
        let other = root.join("users").join(&id);
        fs::create_dir(&other).unwrap();
        fs::create_dir(root.join("users/unrelated")).unwrap();
        fs::write(root.join("users.json"), "{").unwrap();
        let (users, _) = Users::open(root.into()).unwrap();
        let mut list = users.list.lock().unwrap().clone();
        assert!(list.repaired);
        assert_eq!(list.users.len(), 2);
        assert_eq!(list.users[1].id, id);
        list.current = id;
        write(root, &list).unwrap();
        drop(users);
        let (users, data) = Users::open(root.into()).unwrap();
        assert_eq!(data, other);
        assert!(!users.list.lock().unwrap().repaired);
        assert_eq!(fs::read(root.join("nagi.db")).unwrap(), b"original");
    }
}
