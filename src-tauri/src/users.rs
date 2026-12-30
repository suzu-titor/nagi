//! Users of this copy of Nagi, each with a data folder of their own. The first user keeps the
//! folder Nagi has always used, the others live in `users/<id>/` under it. Only one of them is
//! open at a time. An id is made here and never comes from a name.
use crate::store::now_ms;
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

const FIRST: &str = "first";
const LIST: &str = "users.json";
const BACKUP: &str = "users.json.backup";
/// Tells the next start who it is for, so that it does not ask.
const SWITCH: &str = "NAGI_SWITCH_TO";
const HANDOFF: &str = "NAGI_PENDING_LINKS";
const SYMBOLS: [&str; 6] = ["sun", "moon", "star", "wave", "leaf", "boat"];

/// The links this start is for. A restart gets the arguments of the first start again, so it is
/// told which links nobody has opened yet.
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

/// Links that other programs hand over, and where they go now.
enum Way {
    /// The interface is not there yet.
    Kept(Vec<String>),
    Open,
    /// Nagi is about to start again, and the next start opens them.
    Next(Vec<String>),
}

pub struct Links(Mutex<Way>);
impl Links {
    pub fn new() -> Self {
        Self(Mutex::new(Way::Kept(Vec::new())))
    }
    pub fn receive(&self, app: &AppHandle, urls: Vec<String>) {
        match &mut *self.0.lock().unwrap_or_else(|e| e.into_inner()) {
            Way::Kept(kept) => kept.extend(urls),
            Way::Next(kept) => {
                kept.extend(urls);
                hand_over(kept);
            }
            Way::Open => {
                for url in urls {
                    let _ = app.emit_to(
                        crate::UI_WEBVIEW,
                        "app:open-url",
                        serde_json::json!({ "url": url }),
                    );
                }
            }
        }
    }
    fn ready(&self, app: &AppHandle) {
        let mut way = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Way::Kept(kept) = &mut *way {
            let kept = std::mem::take(kept);
            *way = Way::Open;
            drop(way);
            self.receive(app, kept);
        }
    }
    /// `launched` are the links of this start, which nobody has opened while links are kept.
    fn leave(&self, launched: Vec<String>) {
        let mut way = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = Vec::new();
        if let Way::Kept(kept) = &mut *way {
            next = launched;
            next.append(kept);
        }
        hand_over(&next);
        *way = Way::Next(next);
    }
}

fn hand_over(urls: &[String]) {
    std::env::set_var(HANDOFF, serde_json::to_string(urls).unwrap_or_default());
}

fn next_start(app: &AppHandle, id: &str) {
    let launched = app.state::<crate::prefs::PrefsState>().launch_urls();
    app.state::<Links>().leave(launched);
    std::env::set_var(SWITCH, id);
}

/// Before a restart for a setting: the same user comes back without being asked who it is.
pub fn stay(app: &AppHandle) {
    let id = app.state::<Users>().lock().current.clone();
    next_start(app, &id);
}

/// The interface of the open user is on screen.
pub fn ready(app: &AppHandle) {
    app.state::<Users>().told.store(true, Ordering::Relaxed);
    app.state::<Links>().ready(app);
}

#[derive(Clone, Serialize, Deserialize)]
struct User {
    id: String,
    name: String,
    symbol: String,
    /// When someone last left this user, in milliseconds. 0 when that never happened.
    #[serde(default)]
    used: i64,
}

impl User {
    fn first() -> Self {
        Self {
            id: FIRST.into(),
            name: "Me".into(),
            symbol: SYMBOLS[0].into(),
            used: 0,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct List {
    users: Vec<User>,
    current: String,
    ask: bool,
    /// The list was damaged or did not match the folders. Said until the interface is there.
    #[serde(skip_deserializing)]
    repaired: bool,
    /// Someone has to say who is here first.
    #[serde(skip_deserializing)]
    choose: bool,
}

pub struct Users {
    root: PathBuf,
    list: Mutex<List>,
    told: AtomicBool,
    /// Held while Nagi runs, so that no second copy works on these folders.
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

fn put(root: &Path, name: &str, list: &List) -> io::Result<()> {
    use io::Write;
    let tmp = root.join(format!("{name}.new"));
    let mut file = fs::File::create(&tmp)?;
    file.write_all(&serde_json::to_vec_pretty(list)?)?;
    file.sync_all()?;
    drop(file);
    fs::rename(tmp, root.join(name))
}

fn write(root: &Path, list: &List) -> io::Result<()> {
    put(root, LIST, list)?;
    // It only helps when the list is damaged one day.
    let _ = put(root, BACKUP, list);
    Ok(())
}

fn read(root: &Path, name: &str) -> Option<List> {
    serde_json::from_slice(&fs::read(root.join(name)).ok()?).ok()
}

/// The ids that have a folder.
fn folders(root: &Path) -> Vec<String> {
    let parent = root.join("users");
    if !plain_dir(&parent).unwrap_or(false) {
        return Vec::new();
    }
    let entries = fs::read_dir(parent).into_iter().flatten().flatten();
    let mut ids: Vec<String> = entries
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|id| folder(root, id).is_ok())
        .collect();
    ids.sort();
    ids
}

/// The list as it was saved, made to agree with the folders. Nobody who has one is left out.
fn load(root: &Path) -> List {
    let saved = read(root, LIST);
    let backup = read(root, BACKUP);
    let known = saved.is_some();
    let started = known || backup.is_some() || root.join(LIST).exists();
    let mut list = saved.or_else(|| backup.clone()).unwrap_or(List {
        users: vec![User::first()],
        current: FIRST.into(),
        ask: false,
        repaired: false,
        choose: false,
    });
    list.repaired = started && !known;
    let folders = folders(root);
    let before = list.users.len();
    let mut seen = std::collections::HashSet::new();
    list.users.retain(|u| {
        (u.id == FIRST || folders.contains(&u.id))
            && !u.name.trim().is_empty()
            && seen.insert(u.id.clone())
    });
    list.repaired |= list.users.len() != before;
    let kept = |id: &str| {
        let users = &backup.as_ref()?.users;
        users
            .iter()
            .find(|u| u.id == id && !u.name.trim().is_empty())
            .cloned()
    };
    if !seen.contains(FIRST) {
        let first = kept(FIRST).unwrap_or_else(User::first);
        list.users.insert(0, first);
        list.repaired = true;
    }
    for id in folders.into_iter().filter(|id| !seen.contains(id)) {
        list.users.push(kept(&id).unwrap_or_else(|| User {
            name: format!("Recovered {}", &id[..8]),
            symbol: SYMBOLS[1].into(),
            id,
            used: 0,
        }));
        list.repaired = true;
    }
    if !list.users.iter().any(|u| u.id == list.current) {
        list.current = FIRST.into();
        list.repaired = true;
    }
    list
}

impl Users {
    /// The users of a data folder, and the folder of the one to open.
    pub fn open(root: PathBuf) -> io::Result<(Self, PathBuf)> {
        fs::create_dir_all(&root)?;
        let lock = fs::File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(root.join("users.lock"))?;
        // After a switch the Nagi before this one may still be on its way out.
        let mut tries = 0;
        while lock.try_lock().is_err() {
            tries += 1;
            if tries > 200 {
                return Err(io::Error::other("Nagi is already using this folder"));
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let mut list = load(&root);
        let told = std::env::var(SWITCH).is_ok_and(|id| id == list.current);
        std::env::remove_var(SWITCH);
        list.choose = list.ask && list.users.len() > 1 && !told;
        let data = folder(&root, &list.current)?;
        if list.repaired {
            // What was there may still tell someone a name. The backup stays as it is.
            let _ = fs::copy(root.join(LIST), root.join("users.json.damaged"));
            put(&root, LIST, &list)?;
        } else if !root.join(LIST).exists() {
            write(&root, &list)?;
        }
        let users = Self {
            root,
            list: Mutex::new(list),
            told: AtomicBool::new(false),
            _lock: lock,
        };
        Ok((users, data))
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, List> {
        self.list.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Action {
    List,
    /// The question who is here is drawn, and its window can be seen.
    Asking,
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

/// Whether agents, research or downloads would be cut off by leaving.
fn busy(store: &crate::Store) -> rusqlite::Result<bool> {
    store.conn().query_row(
        "SELECT EXISTS (SELECT 1 FROM agent_runs WHERE state IN ('queued', 'running', 'waiting'))
             OR EXISTS (SELECT 1 FROM handoffs WHERE state = 'working')
             OR EXISTS (SELECT 1 FROM downloads WHERE state IN ('in_progress', 'paused'))",
        [],
        |row| row.get(0),
    )
}

/// Moves a folder to the Recycle Bin. On a thread of its own, because the shell wants one that
/// nothing else has set up.
#[cfg(windows)]
fn recycle(path: &Path) -> bool {
    let path = path.to_string_lossy().replace('/', "\\");
    std::thread::spawn(move || recycle_here(&path))
        .join()
        .unwrap_or(false)
}
#[cfg(windows)]
fn recycle_here(path: &str) -> bool {
    use windows::Win32::{System::Com::*, UI::Shell::*};
    use windows_core::HSTRING;
    unsafe {
        if CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_err() {
            return false;
        }
        let result = (|| -> windows_core::Result<bool> {
            let op: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)?;
            let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(path), None)?;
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
    window: tauri::Window,
    state: State<'_, Users>,
    store: State<'_, crate::Store>,
    action: Action,
) -> Result<List, &'static str> {
    let mut live = state.lock();
    let mut next = live.clone();
    let root = &state.root;
    let failed = "Could not save users. Check the data folder and try again.";
    let missing = "This user is unavailable. Restart Nagi to refresh the list.";
    let mut restart = false;
    match action {
        Action::List => {
            if state.told.load(Ordering::Relaxed) {
                next.repaired = false;
                next.choose = false;
            }
            return Ok(next);
        }
        Action::Asking => {
            crate::frame::reveal(&window);
            return Ok(next);
        }
        Action::Ask { on } => next.ask = on,
        Action::Save { id, name, symbol } => {
            let name = name.trim();
            if name.is_empty()
                || name.chars().count() > 40
                || name.chars().any(char::is_control)
                || !SYMBOLS.contains(&symbol.as_str())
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
                let _ = fs::create_dir(&parent);
                if !plain_dir(&parent).unwrap_or(false) {
                    return Err(failed);
                }
                let id = Uuid::new_v4().to_string();
                fs::create_dir(parent.join(&id)).map_err(|_| failed)?;
                next.users.push(User {
                    id,
                    name: name.into(),
                    symbol,
                    used: 0,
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
            if !stop && (busy(&store).map_err(|_| failed)? || crate::t3::busy(&app)) {
                return Err("busy");
            }
            // Who was only suggested by the question was not here.
            if !live.choose || state.told.load(Ordering::Relaxed) {
                let now = now_ms();
                if let Some(u) = next.users.iter_mut().find(|u| u.id == live.current) {
                    u.used = now;
                }
            }
            next.current = id;
            restart = true;
        }
    }
    write(root, &next).map_err(|_| failed)?;
    *live = next.clone();
    drop(live);
    if restart {
        next_start(&app, &next.current);
        crate::start_again(app);
    }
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
    fn add(root: &Path, list: &mut List, name: &str) -> String {
        let id = Uuid::new_v4().to_string();
        fs::create_dir_all(root.join("users").join(&id)).unwrap();
        list.users.push(User {
            id: id.clone(),
            name: name.into(),
            symbol: "moon".into(),
            used: 5,
        });
        id
    }
    fn names(list: &List) -> Vec<&str> {
        list.users.iter().map(|u| u.name.as_str()).collect()
    }

    #[test]
    fn what_was_there_before_is_the_first_user() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join("nagi.db"), "original").unwrap();
        let (users, data) = Users::open(root.into()).unwrap();
        assert_eq!(data, root);
        let list = users.lock().clone();
        assert!(!list.repaired && !list.choose);
        assert_eq!(names(&list), ["Me"]);
        assert_eq!(fs::read(root.join("nagi.db")).unwrap(), b"original");
        assert!(!root.join("users").exists(), "nothing more than is needed");
    }

    #[test]
    fn opens_the_chosen_user_in_their_own_folder_and_asks_only_when_told_to() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (users, _) = Users::open(root.into()).unwrap();
        let mut list = users.lock().clone();
        drop(users);
        list.ask = true;
        write(root, &list).unwrap();
        let (users, _) = Users::open(root.into()).unwrap();
        assert!(!users.lock().choose, "there is nobody to choose from");
        drop(users);
        let id = add(root, &mut list, "Avery");
        list.current = id.clone();
        write(root, &list).unwrap();
        let (users, data) = Users::open(root.into()).unwrap();
        assert_eq!(data, root.join("users").join(id));
        assert!(users.lock().choose && !users.lock().repaired);
    }

    #[test]
    fn a_damaged_list_loses_nobody() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut list = load(root);
        assert!(!list.repaired);
        let id = add(root, &mut list, "Avery");
        write(root, &list).unwrap();
        fs::create_dir(root.join("users/unrelated")).unwrap();
        fs::write(root.join(LIST), "{").unwrap();
        let (users, _) = Users::open(root.into()).unwrap();
        assert!(users.lock().repaired);
        assert_eq!(names(&users.lock()), ["Me", "Avery"], "from the backup");
        drop(users);
        assert!(!load(root).repaired, "said once");
        assert_eq!(fs::read(root.join("users.json.damaged")).unwrap(), b"{");

        // With both gone, the folder is still somebody.
        for name in [LIST, BACKUP] {
            fs::write(root.join(name), "").unwrap();
        }
        let list = load(root);
        assert!(list.repaired);
        assert_eq!(list.users[1].id, id);
        assert_eq!(names(&list)[1], format!("Recovered {}", &id[..8]));
    }

    #[test]
    fn a_folder_that_goes_and_comes_back_keeps_its_name() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut list = load(root);
        let id = add(root, &mut list, "Avery");
        list.current = id.clone();
        write(root, &list).unwrap();
        let (own, away) = (root.join("users").join(&id), root.join("away"));
        fs::rename(&own, &away).unwrap();
        let (users, data) = Users::open(root.into()).unwrap();
        assert_eq!(data, root, "the first user is always there");
        assert_eq!(names(&users.lock()), ["Me"]);
        drop(users);
        fs::rename(&away, &own).unwrap();
        assert_eq!(names(&load(root)), ["Me", "Avery"]);
    }

    #[test]
    fn ids_in_the_list_cannot_lead_out_of_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("root");
        fs::create_dir_all(root.join("users")).unwrap();
        fs::create_dir(dir.path().join("elsewhere")).unwrap();
        let mut list = load(&root);
        for id in ["../../elsewhere", "", "."] {
            list.users.push(User {
                id: id.into(),
                name: "Wrong".into(),
                symbol: "sun".into(),
                used: 0,
            });
        }
        list.current = "../../elsewhere".into();
        write(&root, &list).unwrap();
        let (users, data) = Users::open(root.clone()).unwrap();
        assert_eq!(data, root);
        assert_eq!(names(&users.lock()), ["Me"]);
    }

    #[test]
    fn unfinished_work_is_noticed_before_leaving() {
        let store = crate::Store::in_memory().unwrap();
        assert!(!busy(&store).unwrap());
        store
            .conn()
            .execute_batch(
                "INSERT INTO downloads (id, url, file_name, path, bytes_received, state, can_resume, started_at)
                 VALUES ('d', 'https://example.invalid/a', 'a', 'a', 0, 'in_progress', 0, 1)",
            )
            .unwrap();
        assert!(busy(&store).unwrap());
    }

    #[test]
    fn links_that_come_while_leaving_go_to_the_next_start() {
        let links = Links::new();
        *links.0.lock().unwrap() = Way::Kept(vec!["https://example.invalid/late".into()]);
        links.leave(vec!["https://example.invalid/first".into()]);
        assert_eq!(
            launch_urls(),
            [
                "https://example.invalid/first",
                "https://example.invalid/late"
            ]
        );
        // Once a user has the interface, the links of the start were opened.
        *links.0.lock().unwrap() = Way::Open;
        links.leave(vec!["https://example.invalid/first".into()]);
        assert!(launch_urls().is_empty());
    }
}
