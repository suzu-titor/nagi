//! Brings bookmarks and history over from another browser on this computer. It only reads:
//! databases are copied first, since the other browser may be open, and nothing leaves the
//! computer. Passwords and cookies are never looked at.
mod chromium;
mod firefox;
#[cfg(windows)]
mod icon;
mod page;
pub mod t3;
pub mod vaults;

use crate::{
    error::{AppError, Result},
    prefs::PrefsState,
    store::{new_id, now_ms, Store},
};
use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

/// Between the names of nested folders in the database.
pub const INSIDE: char = '\u{1f}';
const MAX_TITLE: usize = 512;
const MAX_FOLDER: usize = 120;
const MAX_DEPTH: usize = 12;
const MOST_BOOKMARKS: usize = 50_000;
const MOST_VISITS: usize = 50_000;
const LARGEST_FILE: u64 = 1024 * 1024 * 1024;
const LARGEST_PAGE: u64 = 64 * 1024 * 1024;

/// A bookmark as another browser kept it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Mark {
    folder: Vec<String>,
    url: String,
    title: String,
    /// Milliseconds since 1970. 0 when it was not written down.
    made_at: i64,
}
/// A page in another browser's history.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Visit {
    url: String,
    title: String,
    at: i64,
    times: i64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Family {
    /// Profiles are folders beside each other.
    Chromium,
    /// The folder itself may be the profile, as with Opera.
    Opera,
    Firefox,
}
#[derive(Clone, Copy)]
enum Root {
    Local,
    // On macOS every browser keeps its things in one place.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    Roaming,
}

struct Known {
    id: &'static str,
    name: &'static str,
    family: Family,
    root: Root,
    path: &'static str,
}
const fn known(
    id: &'static str,
    name: &'static str,
    family: Family,
    root: Root,
    path: &'static str,
) -> Known {
    Known {
        id,
        name,
        family,
        root,
        path,
    }
}

#[cfg(windows)]
const BROWSERS: &[Known] = {
    use {Family::*, Root::*};
    &[
        known(
            "chrome",
            "Chrome",
            Chromium,
            Local,
            r"Google\Chrome\User Data",
        ),
        known("edge", "Edge", Chromium, Local, r"Microsoft\Edge\User Data"),
        known("firefox", "Firefox", Firefox, Roaming, r"Mozilla\Firefox"),
        known(
            "brave",
            "Brave",
            Chromium,
            Local,
            r"BraveSoftware\Brave-Browser\User Data",
        ),
        known(
            "opera",
            "Opera",
            Opera,
            Roaming,
            r"Opera Software\Opera Stable",
        ),
        known(
            "operagx",
            "Opera GX",
            Opera,
            Roaming,
            r"Opera Software\Opera GX Stable",
        ),
        known("vivaldi", "Vivaldi", Chromium, Local, r"Vivaldi\User Data"),
        known("zen", "Zen", Firefox, Roaming, "zen"),
        known(
            "helium",
            "Helium",
            Chromium,
            Local,
            r"imput\Helium\User Data",
        ),
        known("librewolf", "LibreWolf", Firefox, Roaming, "librewolf"),
        known("waterfox", "Waterfox", Firefox, Roaming, "Waterfox"),
        known("thorium", "Thorium", Chromium, Local, r"Thorium\User Data"),
        known(
            "chromium",
            "Chromium",
            Chromium,
            Local,
            r"Chromium\User Data",
        ),
    ]
};

#[cfg(target_os = "linux")]
const BROWSERS: &[Known] = {
    use {Family::*, Root::*};
    &[
        known("chrome", "Chrome", Chromium, Local, "google-chrome"),
        known("edge", "Edge", Chromium, Local, "microsoft-edge"),
        known("firefox", "Firefox", Firefox, Roaming, ".mozilla/firefox"),
        known(
            "brave",
            "Brave",
            Chromium,
            Local,
            "BraveSoftware/Brave-Browser",
        ),
        known("opera", "Opera", Opera, Local, "opera"),
        known("vivaldi", "Vivaldi", Chromium, Local, "vivaldi"),
        known("zen", "Zen", Firefox, Roaming, ".zen"),
        known("librewolf", "LibreWolf", Firefox, Roaming, ".librewolf"),
        known("chromium", "Chromium", Chromium, Local, "chromium"),
    ]
};

#[cfg(target_os = "macos")]
const BROWSERS: &[Known] = {
    use {Family::*, Root::*};
    &[
        known("chrome", "Chrome", Chromium, Local, "Google/Chrome"),
        known("edge", "Edge", Chromium, Local, "Microsoft Edge"),
        known("firefox", "Firefox", Firefox, Local, "Firefox"),
        known(
            "brave",
            "Brave",
            Chromium,
            Local,
            "BraveSoftware/Brave-Browser",
        ),
        known("opera", "Opera", Opera, Local, "com.operasoftware.Opera"),
        known("vivaldi", "Vivaldi", Chromium, Local, "Vivaldi"),
        known("zen", "Zen", Firefox, Local, "zen"),
        known("chromium", "Chromium", Chromium, Local, "Chromium"),
    ]
};

struct Homes {
    local: PathBuf,
    roaming: PathBuf,
}
impl Homes {
    fn here() -> Option<Self> {
        #[cfg(windows)]
        {
            Some(Self {
                local: std::env::var_os("LOCALAPPDATA")?.into(),
                roaming: std::env::var_os("APPDATA")?.into(),
            })
        }
        #[cfg(target_os = "linux")]
        {
            Some(Self {
                local: dirs::config_dir()?,
                roaming: dirs::home_dir()?,
            })
        }
        #[cfg(target_os = "macos")]
        {
            let support = dirs::config_dir()?;
            Some(Self {
                local: support.clone(),
                roaming: support,
            })
        }
    }
}

/// One profile of one browser.
struct Found {
    known: &'static Known,
    /// The folder's own name, which stays the same between two looks.
    key: String,
    name: String,
    path: PathBuf,
}
impl Found {
    fn id(&self) -> String {
        format!("{}:{}", self.known.id, self.key)
    }
    fn marks(&self) -> Result<Vec<Mark>> {
        match self.known.family {
            Family::Firefox => firefox::marks(&self.path),
            _ => chromium::marks(&self.path),
        }
    }
    fn visits(&self, since: i64) -> Result<Vec<Visit>> {
        match self.known.family {
            Family::Firefox => firefox::visits(&self.path, since),
            _ => chromium::visits(&self.path, since),
        }
    }
}

fn look(homes: &Homes) -> Vec<Found> {
    let mut all = Vec::new();
    for known in BROWSERS {
        let root = match known.root {
            Root::Local => &homes.local,
            Root::Roaming => &homes.roaming,
        };
        let base = root.join(known.path);
        if !base.is_dir() {
            continue;
        }
        let profiles = match known.family {
            Family::Firefox => firefox::profiles(&base),
            family => chromium::profiles(&base, family == Family::Opera),
        };
        all.extend(profiles.into_iter().map(|(key, name, path)| Found {
            known,
            key,
            name,
            path,
        }));
    }
    all
}

/// Opens a copy of a database that its own browser may have open. The copy ends with `Copied`.
struct Copied {
    conn: Connection,
    _folder: Gone,
}
struct Gone(PathBuf);
impl Drop for Gone {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn copied(from: &Path) -> Result<Copied> {
    if fs::metadata(from)?.len() > LARGEST_FILE {
        return Err(AppError::Invalid(
            "That history is too large to read.".into(),
        ));
    }
    let folder = Gone(std::env::temp_dir().join(format!("nagi-{}", new_id())));
    fs::create_dir_all(&folder.0)?;
    let to = folder.0.join("copy.sqlite");
    fs::copy(from, &to)?;
    // What was written last may still be beside it.
    let beside = |p: &Path| {
        let mut name = p.as_os_str().to_owned();
        name.push("-wal");
        PathBuf::from(name)
    };
    if beside(from).is_file() {
        let _ = fs::copy(beside(from), beside(&to));
    }
    let conn = Connection::open_with_flags(&to, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    // Another program's file: nothing in it may run, and it may not reach beyond itself.
    conn.pragma_update(None, "trusted_schema", false)?;
    Ok(Copied {
        conn,
        _folder: folder,
    })
}

fn short(text: &str, most: usize) -> String {
    let clean: String = text.chars().filter(|c| !c.is_control()).collect();
    clean.trim().chars().take(most).collect()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BringSource {
    pub id: String,
    pub browser: String,
    /// The name of the profile, when the browser has more than one.
    pub profile: Option<String>,
    pub bookmarks: usize,
    /// Its icon as a picture address, or nothing.
    pub icon: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct Brought {
    pub bookmarks: usize,
    /// Bookmarks that were in Nagi already.
    pub known: usize,
    pub visits: usize,
}
impl std::ops::AddAssign for Brought {
    fn add_assign(&mut self, more: Self) {
        self.bookmarks += more.bookmarks;
        self.known += more.known;
        self.visits += more.visits;
    }
}

/// Puts everything in at once, or nothing. A page that is a bookmark already is left as it is.
fn keep(store: &Store, from: &str, marks: Vec<Mark>, visits: Vec<Visit>) -> Result<Brought> {
    let mut done = Brought::default();
    let now = now_ms();
    let mut conn = store.conn();
    let tx = conn.transaction()?;
    {
        let mut had: HashSet<String> = tx
            .prepare("SELECT url FROM bookmarks WHERE workspace_id IS NULL")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let mut add = tx.prepare(
            "INSERT INTO bookmarks(id,workspace_id,url,title,created_at,folder) VALUES(?,NULL,?,?,?,?)",
        )?;
        for (nth, mark) in marks.into_iter().take(MOST_BOOKMARKS).enumerate() {
            let Ok(url) = crate::browser::web_url(&mark.url).map(String::from) else {
                continue;
            };
            if !had.insert(url.clone()) {
                done.known += 1;
                continue;
            }
            let mut folder: Vec<String> = mark
                .folder
                .iter()
                .map(|f| short(f, MAX_FOLDER))
                .filter(|f| !f.is_empty())
                .take(MAX_DEPTH)
                .collect();
            if folder.is_empty() {
                folder.push(from.to_owned());
            }
            // Without a date they still keep their order.
            let made = if (1..=now).contains(&mark.made_at) {
                mark.made_at
            } else {
                now - nth as i64
            };
            let inside = folder.join(&INSIDE.to_string());
            add.execute(params![
                new_id(),
                url,
                short(&mark.title, MAX_TITLE),
                made,
                inside
            ])?;
            done.bookmarks += 1;
        }
        let mut see = tx.prepare(
            "INSERT INTO history(id,url,title,visited_at,visit_count) VALUES(?1,?2,?3,?4,?5)
             ON CONFLICT(url) DO UPDATE SET
               title = CASE WHEN history.title = '' THEN excluded.title ELSE history.title END,
               visited_at = MAX(history.visited_at, excluded.visited_at),
               visit_count = MAX(history.visit_count, excluded.visit_count)",
        )?;
        for visit in visits.into_iter().take(MOST_VISITS) {
            let Ok(url) = crate::history::clean_history_url(&visit.url) else {
                continue;
            };
            let title = short(&visit.title, MAX_TITLE);
            let at = visit.at.min(now);
            see.execute(params![
                new_id(),
                url,
                title,
                at,
                visit.times.clamp(1, 100_000)
            ])?;
            done.visits += 1;
        }
    }
    tx.commit()?;
    Ok(done)
}

/// The browsers on this computer that have something to bring.
#[tauri::command(async)]
pub fn bring_sources() -> Vec<BringSource> {
    let Some(homes) = Homes::here() else {
        return Vec::new();
    };
    let all = look(&homes);
    let mut profiles: HashMap<&str, usize> = HashMap::new();
    let counted: Vec<_> = all
        .iter()
        .filter_map(|f| {
            let bookmarks = f.marks().map(|m| m.len()).unwrap_or(0);
            let used = bookmarks > 0 || f.has_history();
            used.then(|| {
                *profiles.entry(f.known.id).or_default() += 1;
                (f, bookmarks)
            })
        })
        .collect();
    #[cfg(windows)]
    let mut icons = icon::Icons::default();
    counted
        .iter()
        .map(|(f, bookmarks)| BringSource {
            id: f.id(),
            browser: f.known.name.into(),
            profile: (profiles[f.known.id] > 1).then(|| f.name.clone()),
            bookmarks: *bookmarks,
            #[cfg(windows)]
            icon: icons.of(f.known.id),
            #[cfg(not(windows))]
            icon: None,
        })
        .collect()
}

impl Found {
    /// Whether there is more than the empty history of a browser that was never used.
    fn has_history(&self) -> bool {
        let (file, empty) = match self.known.family {
            Family::Firefox => ("places.sqlite", 6 * 1024 * 1024),
            _ => ("History", 256 * 1024),
        };
        fs::metadata(self.path.join(file)).is_ok_and(|m| m.len() > empty)
    }
}

#[derive(Debug, Deserialize)]
pub struct What {
    bookmarks: bool,
    history: bool,
}

#[tauri::command(async)]
pub fn bring_take(app: AppHandle, sources: Vec<String>, what: What) -> Result<Brought> {
    let homes = Homes::here().ok_or_else(|| AppError::NotFound("No browser was found.".into()))?;
    let days = app.state::<PrefsState>().get().privacy.history_days;
    // As far back as Nagi keeps its own.
    let since = match days {
        0 => 0,
        days => now_ms() - i64::from(days) * 86_400_000,
    };
    let store = app.state::<Store>();
    let mut done = Brought::default();
    for found in look(&homes).iter().filter(|f| sources.contains(&f.id())) {
        let nothing = |what: &str| {
            AppError::Unavailable(format!("{}'s {what} could not be read.", found.known.name))
        };
        let marks = match what.bookmarks {
            true => found.marks().map_err(|_| nothing("bookmarks"))?,
            false => Vec::new(),
        };
        let visits = match what.history {
            true => found.visits(since).map_err(|_| nothing("history"))?,
            false => Vec::new(),
        };
        done += keep(&store, found.known.name, marks, visits)?;
    }
    Ok(done)
}

/// Bookmarks from a file the person picks, which every browser can write. None if they cancel.
#[tauri::command(async)]
pub fn bring_file(app: AppHandle, store: State<'_, Store>) -> Result<Option<Brought>> {
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Bring bookmarks from a file")
        .add_filter("Bookmarks", &["html", "htm"]);
    if let Some(window) = app.get_window(crate::MAIN_WINDOW) {
        dialog = dialog.set_parent(&window);
    }
    let Some(picked) = dialog.blocking_pick_file() else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|_| AppError::Invalid("Choose a file on this computer.".into()))?;
    from_file(&store, &path).map(Some)
}

fn from_file(store: &Store, path: &Path) -> Result<Brought> {
    if fs::metadata(path)?.len() > LARGEST_PAGE {
        return Err(AppError::Invalid("That file is too large.".into()));
    }
    let marks = page::marks(&String::from_utf8_lossy(&fs::read(path)?));
    if marks.is_empty() {
        return Err(AppError::Invalid(
            "There are no bookmarks in that file.".into(),
        ));
    }
    keep(store, "Bookmarks", marks, Vec::new())
}

#[cfg(test)]
mod tests;
