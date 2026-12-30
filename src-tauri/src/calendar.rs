//! Calendars for the new tab page, read from the private address Google (or anyone else) gives
//! for each. Nagi only reads: whoever has the address can see the calendar, so it is a secret. It
//! is kept encrypted for this Windows account and never told to the interface.
mod ics;

use crate::{
    browser,
    error::{AppError, Result},
    newtab::{read, write},
    store::{new_id, now_ms},
};
use chrono::NaiveDate;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Manager, State};

const LIMIT: usize = 24 * 1024 * 1024;
const MOST: usize = 20;
const GOOGLE: &str = "calendar.google.com";
/// What Google calls the "Secret address in iCal format".
static SECRET: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"https://calendar\.google\.com/calendar/ical/[A-Za-z0-9_%.~+-]+/private-[A-Za-z0-9_-]+/basic\.ics")
        .expect("a fixed pattern")
});
/// Finds such an address in what a page of Google Calendar shows. Its fields are read, never filled.
const LOOK: &str = r#"(() => {
  const found = new Set();
  const seek = (text) => {
    for (const m of String(text ?? '').matchAll(/https:\/\/calendar\.google\.com\/calendar\/ical\/[^\s"'<>]+\/private-[^\s"'<>]+\/basic\.ics/g))
      found.add(m[0]);
  };
  for (const field of document.querySelectorAll('input,textarea')) seek(field.value);
  seek(document.body?.innerText);
  return [...found].slice(0, 20);
})()"#;

#[derive(Serialize, Deserialize, Clone)]
struct Kept {
    id: String,
    name: String,
    address: String,
    shown: bool,
    fetched_at: i64,
    #[serde(default)]
    problem: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CalendarInfo {
    id: String,
    name: String,
    /// Whether adding an event can open Google's own page for it.
    google: bool,
    shown: bool,
    fetched_at: i64,
    /// Why this is an old answer, when asking again did not work.
    problem: Option<String>,
}

impl From<&Kept> for CalendarInfo {
    fn from(k: &Kept) -> Self {
        Self {
            id: k.id.clone(),
            name: k.name.clone(),
            google: k.address.contains(GOOGLE),
            shown: k.shown,
            fetched_at: k.fetched_at,
            problem: k.problem.clone(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEvent {
    calendar: String,
    #[serde(flatten)]
    event: ics::Happening,
}

type Opened = Vec<(String, i64, Arc<ics::Calendar>)>;

pub struct Calendars {
    folder: PathBuf,
    list: Mutex<Option<Vec<Kept>>>,
    /// What was read of each file, so that turning a month does not read it again.
    open: Mutex<Opened>,
    #[cfg(windows)]
    clip: std::sync::atomic::AtomicU32,
}

impl Calendars {
    pub fn new(data: &Path) -> Self {
        Self {
            folder: data.join("calendars"),
            list: Mutex::default(),
            open: Mutex::default(),
            #[cfg(windows)]
            clip: Default::default(),
        }
    }

    fn file(&self, id: &str) -> PathBuf {
        self.folder.join(format!("{id}.dat"))
    }

    /// Changes the list and keeps it, as one step.
    fn with<T>(&self, change: impl FnOnce(&mut Vec<Kept>) -> Result<T>) -> Result<T> {
        let mut held = self.list.lock().unwrap_or_else(|e| e.into_inner());
        let mut list = match held.take() {
            Some(list) => list,
            None => self.load()?,
        };
        let before = serde_json::to_vec(&list)?;
        let done = change(&mut list);
        let after = serde_json::to_vec(&list)?;
        let saved = if after == before {
            Ok(())
        } else {
            seal(&after).and_then(|bytes| write(&self.folder.join("list.dat"), &bytes))
        };
        *held = Some(list);
        saved.and(done)
    }

    fn load(&self) -> Result<Vec<Kept>> {
        let path = self.folder.join("list.dat");
        let Some(bytes) = read(&path, 1024 * 1024)? else {
            return Ok(Vec::new());
        };
        // Another Windows account, or a copy on another computer, cannot open it. Then the
        // calendars are connected again.
        Ok(unseal(&bytes)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default())
    }

    fn all(&self) -> Result<Vec<Kept>> {
        self.with(|list| Ok(list.clone()))
    }

    fn infos(&self) -> Result<Vec<CalendarInfo>> {
        Ok(self.all()?.iter().map(Into::into).collect())
    }

    /// Keeps a calendar that was just fetched. One that is there already stays as it is.
    fn connect(&self, address: &str, text: &str, calendar: ics::Calendar) -> Result<CalendarInfo> {
        let fresh = Kept {
            id: new_id(),
            name: calendar.name.clone().unwrap_or_else(|| "Calendar".into()),
            address: address.to_owned(),
            shown: true,
            fetched_at: now_ms(),
            problem: None,
        };
        let kept = self.with(|list| {
            if let Some(known) = list.iter_mut().find(|k| k.address == address) {
                known.fetched_at = fresh.fetched_at;
                known.problem = None;
                return Ok(known.clone());
            }
            if list.len() >= MOST {
                return Err(AppError::Invalid(
                    "That is as many calendars as fit. Remove one first.".into(),
                ));
            }
            list.push(fresh.clone());
            Ok(fresh)
        })?;
        self.keep(&kept, text, calendar)?;
        Ok((&kept).into())
    }

    fn keep(&self, kept: &Kept, text: &str, calendar: ics::Calendar) -> Result<()> {
        write(&self.file(&kept.id), &seal(text.as_bytes())?)?;
        let mut open = self.open.lock().unwrap_or_else(|e| e.into_inner());
        open.retain(|(id, ..)| *id != kept.id);
        open.push((kept.id.clone(), kept.fetched_at, Arc::new(calendar)));
        Ok(())
    }

    fn opened(&self, kept: &Kept) -> Option<Arc<ics::Calendar>> {
        let mut open = self.open.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((.., calendar)) = open.iter().find(|(id, ..)| *id == kept.id) {
            return Some(calendar.clone());
        }
        let bytes = read(&self.file(&kept.id), LIMIT as u64 * 2).ok()??;
        let text = String::from_utf8(unseal(&bytes).ok()?).ok()?;
        let calendar = Arc::new(ics::read(&text)?);
        open.push((kept.id.clone(), kept.fetched_at, calendar.clone()));
        Some(calendar)
    }

    fn remove(&self, id: &str) -> Result<()> {
        self.with(|list| {
            list.retain(|k| k.id != id);
            Ok(())
        })?;
        self.open
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|(open, ..)| open != id);
        match std::fs::remove_file(self.file(id)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }
}

/// Only this Windows account can read it again.
#[cfg(windows)]
pub(crate) fn seal(bytes: &[u8]) -> Result<Vec<u8>> {
    crypt(bytes, true)
}
#[cfg(windows)]
pub(crate) fn unseal(bytes: &[u8]) -> Result<Vec<u8>> {
    crypt(bytes, false)
}
#[cfg(windows)]
fn crypt(bytes: &[u8], seal: bool) -> Result<Vec<u8>> {
    use windows::Win32::{
        Foundation::{LocalFree, HLOCAL},
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(bytes.len())
            .map_err(|_| AppError::Invalid("That is too large to keep.".into()))?,
        pbData: bytes.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    let quiet = CRYPTPROTECT_UI_FORBIDDEN;
    // SAFETY: Windows only reads `input`, and what it hands back is copied and freed once.
    unsafe {
        if seal {
            CryptProtectData(&input, None, None, None, None, quiet, &mut output)
        } else {
            CryptUnprotectData(&input, None, None, None, None, quiet, &mut output)
        }
        .map_err(|_| AppError::Internal("Windows couldn't protect this.".into()))?;
        let copy = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(output.pbData.cast())));
        Ok(copy)
    }
}
// Elsewhere the folder is this account's own, and nothing is there to seal with.
#[cfg(not(windows))]
pub(crate) fn seal(_bytes: &[u8]) -> Result<Vec<u8>> {
    // What is sealed is a secret, and there is nothing here yet that keeps one.
    Err(AppError::Unavailable(
        "Nagi can keep keys and private addresses on Windows only so far.".into(),
    ))
}
#[cfg(not(windows))]
pub(crate) fn unseal(bytes: &[u8]) -> Result<Vec<u8>> {
    Ok(bytes.to_vec())
}

/// The address as it can be asked, whatever was pasted around it.
fn tidy(address: &str) -> Result<String> {
    let text = address.trim();
    let text = text
        .strip_prefix("webcal://")
        .map_or_else(|| text.to_owned(), |rest| format!("https://{rest}"));
    let url = url::Url::parse(&text)
        .ok()
        .filter(|u| u.scheme() == "https" && u.host_str().is_some() && text.len() < 2000)
        .ok_or_else(|| {
            AppError::Invalid(
                "That is not a calendar's address. It starts with https:// and usually ends in .ics."
                    .into(),
            )
        })?;
    if url.host_str() == Some(GOOGLE) && !url.path().ends_with(".ics") {
        return Err(AppError::Invalid(
            "That opens Google Calendar itself. Choose Connect Google Calendar instead.".into(),
        ));
    }
    Ok(url.into())
}

async fn fetch(address: &str) -> Result<(String, ics::Calendar)> {
    let offline = || AppError::Unavailable("Couldn't reach the calendar.".into());
    let client = reqwest::Client::builder()
        .user_agent("Nagi")
        .https_only(true)
        .redirect(reqwest::redirect::Policy::limited(4))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(40))
        .build()
        .map_err(|_| offline())?;
    let mut answer = client.get(address).send().await.map_err(|_| offline())?;
    match answer.status().as_u16() {
        200 => {}
        401 | 403 | 404 | 410 => {
            return Err(AppError::Unavailable(
                "This address no longer opens the calendar. Remove it and connect it again.".into(),
            ))
        }
        code => {
            return Err(AppError::Unavailable(format!(
                "The calendar answered with error {code}."
            )))
        }
    }
    let mut bytes = Vec::new();
    while let Some(part) = answer.chunk().await.map_err(|_| offline())? {
        bytes.extend_from_slice(&part);
        if bytes.len() > LIMIT {
            return Err(AppError::Invalid("That calendar is too large.".into()));
        }
    }
    let odd = || AppError::Invalid("There is no calendar at that address.".into());
    let text = String::from_utf8(bytes).map_err(|_| odd())?;
    let calendar = ics::read(&text).ok_or_else(odd)?;
    Ok((text, calendar))
}

#[tauri::command(async)]
pub fn calendar_list(calendars: State<'_, Calendars>) -> Result<Vec<CalendarInfo>> {
    calendars.infos()
}

/// What happens from the day `from` up to but not including `to`, in the calendars that are shown.
#[tauri::command(async)]
pub fn calendar_events(
    calendars: State<'_, Calendars>,
    from: NaiveDate,
    to: NaiveDate,
) -> Result<Vec<CalendarEvent>> {
    if to <= from || (to - from).num_days() > 400 {
        return Err(AppError::Invalid("Choose a shorter time.".into()));
    }
    let mut out = Vec::new();
    for kept in calendars.all()?.iter().filter(|k| k.shown) {
        let Some(calendar) = calendars.opened(kept) else {
            continue;
        };
        out.extend(
            calendar
                .between(from, to)
                .into_iter()
                .map(|event| CalendarEvent {
                    calendar: kept.id.clone(),
                    event,
                }),
        );
    }
    Ok(out)
}

/// Asks every calendar again. One that does not answer keeps what it had and says so.
#[tauri::command]
pub async fn calendar_refresh(app: AppHandle) -> Result<Vec<CalendarInfo>> {
    let calendars = app.state::<Calendars>();
    for kept in calendars.all()? {
        let answer = fetch(&kept.address).await;
        let problem = answer.as_ref().err().map(ToString::to_string);
        let now = now_ms();
        let there = calendars.with(|list| {
            let Some(known) = list.iter_mut().find(|k| k.id == kept.id) else {
                return Ok(None);
            };
            known.problem = problem;
            if let Ok((_, calendar)) = &answer {
                known.fetched_at = now;
                if let Some(name) = &calendar.name {
                    known.name.clone_from(name);
                }
            }
            Ok(Some(known.clone()))
        })?;
        // It may have been removed while its server was asked.
        if let (Some(known), Ok((text, calendar))) = (there, answer) {
            calendars.keep(&known, &text, calendar)?;
        }
    }
    calendars.infos()
}

#[tauri::command]
pub async fn calendar_add(app: AppHandle, address: String) -> Result<CalendarInfo> {
    let address = tidy(&address)?;
    let (text, calendar) = fetch(&address).await?;
    app.state::<Calendars>().connect(&address, &text, calendar)
}

/// While somebody connects Google Calendar: takes the private address of the calendar they opened
/// in its settings, from the page or from its copy button. Answers with what was connected now.
#[tauri::command]
pub async fn calendar_look(app: AppHandle, tab_id: String) -> Result<Vec<CalendarInfo>> {
    let calendars = app.state::<Calendars>();
    let mut seen = browser::look(&app, &tab_id, GOOGLE, LOOK)?;
    seen.extend(calendars.copied());
    let known = calendars.all()?;
    let mut fresh: Vec<&str> = seen
        .iter()
        .filter_map(|text| SECRET.find(text))
        .map(|m| m.as_str())
        .filter(|address| !known.iter().any(|k| k.address == *address))
        .collect();
    fresh.sort_unstable();
    fresh.dedup();
    let mut out = Vec::new();
    for address in fresh {
        let (text, calendar) = fetch(address).await?;
        out.push(calendars.connect(address, &text, calendar)?);
    }
    Ok(out)
}

impl Calendars {
    /// A private Google address on the clipboard. Anything else there is left alone and forgotten,
    /// and nothing is read twice.
    #[cfg(windows)]
    fn copied(&self) -> Option<String> {
        use std::sync::atomic::Ordering;
        use windows::Win32::{
            Foundation::HGLOBAL,
            System::{
                DataExchange::{
                    CloseClipboard, GetClipboardData, GetClipboardSequenceNumber, OpenClipboard,
                },
                Memory::{GlobalLock, GlobalSize, GlobalUnlock},
                Ole::CF_UNICODETEXT,
            },
        };
        // SAFETY: the clipboard's memory is only read while it is open and locked, within its size.
        unsafe {
            let turn = GetClipboardSequenceNumber();
            if self.clip.load(Ordering::Relaxed) == turn || OpenClipboard(None).is_err() {
                return None;
            }
            self.clip.store(turn, Ordering::Relaxed);
            let text = GetClipboardData(CF_UNICODETEXT.0.into())
                .ok()
                .and_then(|handle| {
                    let memory = HGLOBAL(handle.0);
                    let at = GlobalLock(memory).cast::<u16>();
                    if at.is_null() {
                        return None;
                    }
                    let most = (GlobalSize(memory) / 2).min(2000);
                    let units = std::slice::from_raw_parts(at, most);
                    let end = units.iter().position(|c| *c == 0).unwrap_or(most);
                    let text = String::from_utf16_lossy(&units[..end]);
                    let _ = GlobalUnlock(memory);
                    Some(text)
                });
            let _ = CloseClipboard();
            text.filter(|t| SECRET.is_match(t))
        }
    }
    #[cfg(not(windows))]
    fn copied(&self) -> Option<String> {
        None
    }
}

#[tauri::command(async)]
pub fn calendar_show(calendars: State<'_, Calendars>, id: String, shown: bool) -> Result<()> {
    calendars.with(|list| {
        if let Some(kept) = list.iter_mut().find(|k| k.id == id) {
            kept.shown = shown;
        }
        Ok(())
    })
}

#[tauri::command(async)]
pub fn calendar_remove(calendars: State<'_, Calendars>, id: String) -> Result<()> {
    calendars.remove(&id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    const TEXT: &str = "BEGIN:VCALENDAR\nX-WR-CALNAME:Tides\nBEGIN:VEVENT\nUID:a\nSUMMARY:High water\nDTSTART;VALUE=DATE:20261227\nEND:VEVENT\nEND:VCALENDAR\n";
    const ADDRESS: &str =
        "https://calendar.google.com/calendar/ical/someone%40example.com/private-0123456789abcdef/basic.ics";

    #[cfg(windows)]
    #[test]
    fn a_calendar_is_kept_sealed_and_is_there_after_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let calendars = Calendars::new(dir.path());
        let info = calendars
            .connect(ADDRESS, TEXT, ics::read(TEXT).unwrap())
            .unwrap();
        assert_eq!((info.name.as_str(), info.google), ("Tides", true));
        // Connecting it twice changes nothing.
        let again = calendars
            .connect(ADDRESS, TEXT, ics::read(TEXT).unwrap())
            .unwrap();
        assert_eq!(again.id, info.id);

        #[cfg(windows)]
        for file in std::fs::read_dir(dir.path().join("calendars")).unwrap() {
            let bytes = std::fs::read(file.unwrap().path()).unwrap();
            let text = String::from_utf8_lossy(&bytes);
            assert!(!text.contains("private-") && !text.contains("High water"));
        }
        let later = Calendars::new(dir.path());
        let kept = later.all().unwrap();
        assert_eq!(kept[0].address, ADDRESS);
        let day: NaiveDate = "2026-12-27".parse().unwrap();
        let found = later
            .opened(&kept[0])
            .unwrap()
            .between(day, day.succ_opt().unwrap());
        assert_eq!(found[0].title, "High water");

        later.remove(&info.id).unwrap();
        assert!(later.all().unwrap().is_empty());
        assert!(!later.file(&info.id).exists());
        // The interface never hears the address.
        assert!(!serde_json::to_string(&info).unwrap().contains("private-"));
    }

    #[test]
    fn addresses_are_tidied_and_odd_ones_refused() {
        assert_eq!(
            tidy("  webcal://example.org/a.ics ").unwrap(),
            "https://example.org/a.ics"
        );
        assert_eq!(tidy(ADDRESS).unwrap(), ADDRESS);
        for odd in [
            "",
            "calendar",
            "http://example.org/a.ics",
            "file:///c:/a.ics",
            "https://calendar.google.com/calendar/u/0/r",
        ] {
            assert!(tidy(odd).is_err(), "{odd}");
        }
        assert!(SECRET.is_match(ADDRESS));
        assert!(!SECRET.is_match("https://calendar.google.com/calendar/ical/a/public/basic.ics"));
        assert!(!SECRET.is_match(
            "https://calendar.google.com.example.org/calendar/ical/a/private-0123456789/basic.ics"
        ));
    }

    /// Asks Google for a calendar everybody can see: `cargo test real_calendar -- --ignored`
    #[test]
    #[ignore]
    fn a_real_calendar_is_read() {
        let address = "https://calendar.google.com/calendar/ical/en.uk%23holiday%40group.v.calendar.google.com/public/basic.ics";
        let (_, calendar) = tauri::async_runtime::block_on(fetch(address)).unwrap();
        let found = calendar.between("2026-12-01".parse().unwrap(), "2027-01-02".parse().unwrap());
        println!("{:?}: {found:#?}", calendar.name);
        assert!(found.iter().any(|h| h.title.contains("Christmas Day")));
    }
}
