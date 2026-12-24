//! Notebook notes. Every query is scoped to a workspace so one project can
//! never read, change or delete another's notes.
use crate::{
    error::{AppError, Result},
    store::{new_id, now_ms, Store},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};
use tauri::State;
use url::Url;

const MAX_TITLE: usize = 500;
const MAX_BODY: usize = 1_000_000;
const MAX_SOURCE_TITLE: usize = 500;
const MAX_SOURCE_URL: usize = 8_192;
const MAX_QUERY: usize = 500;
const MAX_NOTES_EXPORT: usize = 5_000;
const MAX_FILENAME: usize = 80;

/// Matched anywhere in a name after case, `-` and `_` are removed, so that
/// `authToken`, `X-Amz-Security-Token` and `refresh_token` are all caught.
const SECRET_PARTS: &[&str] = &[
    "token",
    "secret",
    "passw",
    "signature",
    "apikey",
    "accesskey",
    "session",
    "credential",
    "jwt",
    "oauth",
    "csrf",
    "xsrf",
];
/// Short names that are only secret when they are the whole name.
const SECRET_NAMES: &[&str] = &[
    "key",
    "code",
    "sig",
    "auth",
    "authorization",
    "pwd",
    "sid",
    "ticket",
    "otp",
    "nonce",
];

const TRACKING_PARAMS: &[&str] = &["gclid", "fbclid", "msclkid", "dclid", "mc_eid", "igshid"];

const RESERVED_STEMS: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM0", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
    "COM8", "COM9", "LPT0", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSource {
    pub url: String,
    pub title: String,
    pub captured_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    pub workspace_id: String,
    pub title: String,
    pub body: String,
    pub source: Option<NoteSource>,
    pub created_at: i64,
    pub updated_at: i64,
}

fn missing_workspace() -> AppError {
    AppError::NotFound("That workspace no longer exists.".into())
}

fn missing_note() -> AppError {
    AppError::NotFound("That note is not in this project.".into())
}

fn require_workspace(conn: &Connection, workspace_id: &str) -> Result<()> {
    if workspace_id.is_empty() {
        return Err(AppError::Invalid("Choose a project first.".into()));
    }
    let found: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM workspaces WHERE id = ?1",
            [workspace_id],
            |r| r.get(0),
        )
        .optional()?;
    found.map(|_| ()).ok_or_else(missing_workspace)
}

fn char_len(text: &str) -> usize {
    text.chars().count()
}

fn check_title(title: &str) -> Result<()> {
    if char_len(title) > MAX_TITLE {
        return Err(AppError::Invalid("This title is too long to save.".into()));
    }
    Ok(())
}

fn check_body(body: &str) -> Result<()> {
    if char_len(body) > MAX_BODY {
        return Err(AppError::Invalid("This note is too long to save.".into()));
    }
    Ok(())
}

fn is_stripped_param(name: &str) -> bool {
    let key = name.trim().to_ascii_lowercase();
    let plain = key.replace(['-', '_', '.'], "");
    key.starts_with("utm_")
        || plain.starts_with("xamz")
        || plain.starts_with("xgoog")
        || TRACKING_PARAMS.contains(&key.as_str())
        || SECRET_NAMES.contains(&plain.as_str())
        || SECRET_PARTS.iter().any(|part| plain.contains(part))
}

/// Keeps an http(s) address, without credentials, fragments or secret and
/// tracking query parameters. Ordinary parameters stay in their original order.
pub fn clean_source_url(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || char_len(trimmed) > MAX_SOURCE_URL {
        return Err(AppError::Invalid(
            "That address cannot be saved with a note.".into(),
        ));
    }
    let mut url = Url::parse(trimmed)
        .map_err(|_| AppError::Invalid("That address cannot be saved with a note.".into()))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(AppError::Invalid(
            "Only web addresses can be saved with a note.".into(),
        ));
    }
    if url.host_str().is_none() {
        return Err(AppError::Invalid(
            "That address cannot be saved with a note.".into(),
        ));
    }
    let _ = url.set_username("");
    let _ = url.set_password(None);
    url.set_fragment(None);

    let kept: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(name, _)| !is_stripped_param(name))
        .map(|(name, value)| (name.into_owned(), value.into_owned()))
        .collect();
    if kept.is_empty() {
        url.set_query(None);
    } else {
        url.query_pairs_mut().clear();
        for (name, value) in kept {
            url.query_pairs_mut().append_pair(&name, &value);
        }
    }
    Ok(url.into())
}

fn clean_source(source: Option<NoteSource>) -> Result<Option<NoteSource>> {
    match source {
        None => Ok(None),
        Some(source) => {
            Ok(Some(NoteSource {
                url: clean_source_url(&source.url)?,
                // Pages choose their titles, so a long one must not block a note.
                title: source.title.chars().take(MAX_SOURCE_TITLE).collect(),
                captured_at: source.captured_at,
            }))
        }
    }
}

fn read_note(row: &rusqlite::Row<'_>) -> rusqlite::Result<Note> {
    let source_url: Option<String> = row.get(4)?;
    let source_title: Option<String> = row.get(5)?;
    let captured_at: Option<i64> = row.get(6)?;
    let source = match (source_url, source_title, captured_at) {
        (Some(url), title, captured) => Some(NoteSource {
            url,
            title: title.unwrap_or_default(),
            captured_at: captured.unwrap_or(0),
        }),
        _ => None,
    };
    Ok(Note {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        title: row.get(2)?,
        body: row.get(3)?,
        source,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

const NOTE_COLUMNS: &str =
    "id, workspace_id, title, body, source_url, source_title, captured_at, created_at, updated_at";

fn load_note(conn: &Connection, workspace_id: &str, id: &str, deleted: bool) -> Result<Note> {
    let sql = if deleted {
        format!(
            "SELECT {NOTE_COLUMNS} FROM notes
             WHERE id = ?1 AND workspace_id = ?2 AND deleted_at IS NOT NULL"
        )
    } else {
        format!(
            "SELECT {NOTE_COLUMNS} FROM notes
             WHERE id = ?1 AND workspace_id = ?2 AND deleted_at IS NULL"
        )
    };
    conn.query_row(&sql, params![id, workspace_id], read_note)
        .optional()?
        .ok_or_else(missing_note)
}

fn load_live_notes(conn: &Connection, workspace_id: &str) -> Result<Vec<Note>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {NOTE_COLUMNS} FROM notes
         WHERE workspace_id = ?1 AND deleted_at IS NULL
         ORDER BY updated_at DESC, id DESC"
    ))?;
    let notes = stmt
        .query_map([workspace_id], read_note)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(notes)
}

fn contains_unicode(haystack: &str, needle: &str) -> bool {
    haystack.to_lowercase().contains(needle)
}

pub fn list(store: &Store, workspace_id: &str) -> Result<Vec<Note>> {
    let conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    load_live_notes(&conn, workspace_id)
}

pub fn search(store: &Store, workspace_id: &str, query: &str) -> Result<Vec<Note>> {
    if char_len(query) > MAX_QUERY {
        return Err(AppError::Invalid("That search is too long.".into()));
    }
    let notes = list(store, workspace_id)?;
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(notes);
    }
    Ok(notes
        .into_iter()
        .filter(|note| {
            contains_unicode(&note.title, &needle)
                || contains_unicode(&note.body, &needle)
                || note
                    .source
                    .as_ref()
                    .is_some_and(|source| contains_unicode(&source.title, &needle))
        })
        .collect())
}

pub fn create(
    store: &Store,
    workspace_id: &str,
    title: &str,
    body: &str,
    source: Option<NoteSource>,
) -> Result<Note> {
    check_title(title)?;
    check_body(body)?;
    let source = clean_source(source)?;
    let conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    let now = now_ms();
    let note = Note {
        id: new_id(),
        workspace_id: workspace_id.to_string(),
        title: title.to_string(),
        body: body.to_string(),
        source,
        created_at: now,
        updated_at: now,
    };
    conn.execute(
        "INSERT INTO notes (
            id, workspace_id, title, body, source_url, source_title, captured_at,
            created_at, updated_at, deleted_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL)",
        params![
            note.id,
            note.workspace_id,
            note.title,
            note.body,
            note.source.as_ref().map(|s| s.url.as_str()),
            note.source.as_ref().map(|s| s.title.as_str()),
            note.source.as_ref().map(|s| s.captured_at),
            note.created_at,
            note.updated_at,
        ],
    )?;
    Ok(note)
}

pub fn update(
    store: &Store,
    workspace_id: &str,
    id: &str,
    title: &str,
    body: &str,
) -> Result<Note> {
    check_title(title)?;
    check_body(body)?;
    let conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    let mut note = load_note(&conn, workspace_id, id, false)?;
    let now = now_ms();
    let changed = conn.execute(
        "UPDATE notes SET title = ?1, body = ?2, updated_at = ?3
         WHERE id = ?4 AND workspace_id = ?5 AND deleted_at IS NULL",
        params![title, body, now, id, workspace_id],
    )?;
    if changed == 0 {
        return Err(missing_note());
    }
    note.title = title.to_string();
    note.body = body.to_string();
    note.updated_at = now;
    Ok(note)
}

pub fn delete(store: &Store, workspace_id: &str, id: &str) -> Result<()> {
    let conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    let changed = conn.execute(
        "UPDATE notes SET deleted_at = ?1
         WHERE id = ?2 AND workspace_id = ?3 AND deleted_at IS NULL",
        params![now_ms(), id, workspace_id],
    )?;
    if changed == 0 {
        return Err(missing_note());
    }
    Ok(())
}

pub fn restore(store: &Store, workspace_id: &str, id: &str) -> Result<Note> {
    let conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    let changed = conn.execute(
        "UPDATE notes SET deleted_at = NULL, updated_at = ?1
         WHERE id = ?2 AND workspace_id = ?3 AND deleted_at IS NOT NULL",
        params![now_ms(), id, workspace_id],
    )?;
    if changed == 0 {
        return Err(missing_note());
    }
    load_note(&conn, workspace_id, id, false)
}

fn reserved_stem(stem: &str) -> bool {
    let head = stem.split('.').next().unwrap_or(stem).trim_end_matches(' ');
    RESERVED_STEMS
        .iter()
        .any(|name| head.eq_ignore_ascii_case(name))
}

fn sanitize_filename(title: &str) -> String {
    let mut out = String::new();
    for ch in title.chars() {
        if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
            if !out.ends_with('-') {
                out.push('-');
            }
        } else {
            out.push(ch);
        }
    }
    let mut stem = out.trim().trim_end_matches(['.', ' ']).to_string();
    if char_len(&stem) > MAX_FILENAME {
        stem = stem.chars().take(MAX_FILENAME).collect();
        stem = stem.trim_end_matches(['.', ' ']).to_string();
    }
    if stem.is_empty() {
        stem = "Untitled".into();
    }
    if reserved_stem(&stem) {
        let prefix = "Note ";
        let limit = MAX_FILENAME.saturating_sub(prefix.len());
        let clipped: String = stem.chars().take(limit).collect();
        stem = format!("{prefix}{}", clipped.trim_end_matches(['.', ' ']));
    }
    stem
}

fn unique_path(dir: &Path, stem: &str, used: &mut HashSet<String>) -> PathBuf {
    let mut n = 1;
    loop {
        let name = if n == 1 {
            format!("{stem}.md")
        } else {
            format!("{stem} ({n}).md")
        };
        let key = name.to_lowercase();
        let path = dir.join(&name);
        if !used.contains(&key) && !path.exists() {
            used.insert(key);
            return path;
        }
        n += 1;
    }
}

fn format_utc(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let tod = secs.rem_euclid(86_400) as u32;
    let hour = tod / 3600;
    let min = (tod % 3600) / 60;
    let sec = tod % 60;
    // Civil date from days since Unix epoch (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = (z - era * 146_097) as u32;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02} {hour:02}:{min:02}:{sec:02} UTC")
}

fn export_markdown(note: &Note) -> String {
    let mut out = String::new();
    let heading = if note.title.trim().is_empty() {
        "Untitled"
    } else {
        note.title.trim()
    };
    out.push_str("# ");
    out.push_str(heading);
    out.push_str("\n\n");
    if let Some(source) = &note.source {
        out.push_str("Source: ");
        if source.title.trim().is_empty() {
            out.push_str(&source.url);
        } else {
            out.push_str(source.title.trim());
            out.push_str("\nURL: ");
            out.push_str(&source.url);
        }
        out.push('\n');
        if source.captured_at > 0 {
            out.push_str("Captured: ");
            out.push_str(&format_utc(source.captured_at));
            out.push('\n');
        }
        out.push('\n');
    }
    out.push_str(&note.body);
    if !note.body.ends_with('\n') {
        out.push('\n');
    }
    out
}

fn write_new_file(path: &Path, contents: &str) -> Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    file.write_all(contents.as_bytes())?;
    file.sync_all()?;
    Ok(())
}

pub fn export(store: &Store, workspace_id: &str, directory: &str) -> Result<usize> {
    let notes = list(store, workspace_id)?;
    if notes.len() > MAX_NOTES_EXPORT {
        return Err(AppError::Invalid(
            "There are too many notes to export at once.".into(),
        ));
    }
    let dir = PathBuf::from(directory);
    if !dir.is_absolute() {
        return Err(AppError::Invalid(
            "Choose a folder with the folder picker.".into(),
        ));
    }
    let meta = fs::metadata(&dir)
        .map_err(|_| AppError::NotFound("That folder is missing or cannot be opened.".into()))?;
    if !meta.is_dir() {
        return Err(AppError::Invalid("Choose a folder to export into.".into()));
    }
    let mut used = HashSet::new();
    let mut written = 0;
    for note in notes {
        let stem = sanitize_filename(&note.title);
        let path = unique_path(&dir, &stem, &mut used);
        write_new_file(&path, &export_markdown(&note))?;
        written += 1;
    }
    Ok(written)
}

#[tauri::command(async)]
pub fn note_list(store: State<'_, Store>, workspace_id: String) -> Result<Vec<Note>> {
    list(&store, &workspace_id)
}

#[tauri::command(async)]
pub fn note_search(
    store: State<'_, Store>,
    workspace_id: String,
    query: String,
) -> Result<Vec<Note>> {
    search(&store, &workspace_id, &query)
}

#[tauri::command(async)]
pub fn note_create(
    store: State<'_, Store>,
    workspace_id: String,
    title: String,
    body: String,
    source: Option<NoteSource>,
) -> Result<Note> {
    create(&store, &workspace_id, &title, &body, source)
}

#[tauri::command(async)]
pub fn note_update(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    title: String,
    body: String,
) -> Result<Note> {
    update(&store, &workspace_id, &id, &title, &body)
}

#[tauri::command(async)]
pub fn note_delete(store: State<'_, Store>, workspace_id: String, id: String) -> Result<()> {
    delete(&store, &workspace_id, &id)
}

#[tauri::command(async)]
pub fn note_restore(store: State<'_, Store>, workspace_id: String, id: String) -> Result<Note> {
    restore(&store, &workspace_id, &id)
}

#[tauri::command(async)]
pub fn note_export(
    store: State<'_, Store>,
    workspace_id: String,
    directory: String,
) -> Result<usize> {
    export(&store, &workspace_id, &directory)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Store;

    fn store_with(ids: &[&str]) -> Store {
        let store = Store::in_memory().unwrap();
        {
            let conn = store.conn();
            for id in ids {
                conn.execute(
                    "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
                     VALUES (?1, ?1, NULL, 0, 1, 1)",
                    [id],
                )
                .unwrap();
            }
        }
        store
    }

    fn source(url: &str, title: &str) -> NoteSource {
        NoteSource {
            url: url.into(),
            title: title.into(),
            captured_at: 1_704_067_200_000,
        }
    }

    #[test]
    fn keeps_multiline_unicode_text() {
        let store = store_with(&["w"]);
        let body = "Hello 👋\r\n漢字とかな\r\ncafe\u{0301} and e\u{0301}";
        let note = create(&store, "w", "タイトル 🎉", body, None).unwrap();
        let listed = list(&store, "w").unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].title, "タイトル 🎉");
        assert_eq!(listed[0].body, body);
        let found = search(&store, "w", "漢字").unwrap();
        assert_eq!(found[0].id, note.id);
        let found = search(&store, "w", "cafe\u{0301}").unwrap();
        assert_eq!(found[0].id, note.id);
    }

    #[test]
    fn search_is_unicode_case_insensitive_and_literal() {
        let store = store_with(&["w"]);
        create(
            &store,
            "w",
            "Café Notes",
            "Price is 100% of the _total_",
            Some(source("https://example.com/a", "Σελίδα")),
        )
        .unwrap();
        create(&store, "w", "Other", "plain", None).unwrap();

        let cafe = search(&store, "w", "CAFÉ").unwrap();
        assert_eq!(cafe.len(), 1);
        assert_eq!(cafe[0].title, "Café Notes");

        let greek = search(&store, "w", "σελίδα").unwrap();
        assert_eq!(greek.len(), 1);

        let percent = search(&store, "w", "100%").unwrap();
        assert_eq!(percent.len(), 1);
        let underscore = search(&store, "w", "_total_").unwrap();
        assert_eq!(underscore.len(), 1);
        let wildcard = search(&store, "w", "%").unwrap();
        assert_eq!(wildcard.len(), 1);
        let under = search(&store, "w", "_").unwrap();
        assert_eq!(under.len(), 1);
    }

    #[test]
    fn cleans_secrets_and_tracking_from_source_urls() {
        let cleaned = clean_source_url(
            "https://user:secret@example.com/path?page=2&utm_source=news&token=abc&keep=yes&fbclid=zz#frag",
        )
        .unwrap();
        assert_eq!(cleaned, "https://example.com/path?page=2&keep=yes");

        let aws = clean_source_url(
            "https://bucket.s3.amazonaws.com/obj?X-Amz-Signature=abcd&X-Amz-Credential=x&page=2",
        )
        .unwrap();
        assert_eq!(aws, "https://bucket.s3.amazonaws.com/obj?page=2");

        assert!(clean_source_url("javascript:alert(1)").is_err());
        assert!(clean_source_url("file:///C:/secret.txt").is_err());
        assert!(clean_source_url("ftp://example.com/a").is_err());
    }

    #[test]
    fn create_always_cleans_the_source_url() {
        let store = store_with(&["w"]);
        let note = create(
            &store,
            "w",
            "Kept",
            "passage",
            Some(source(
                "https://name:pass@example.com/a?access_token=s3cret&q=nagi#section",
                "Example",
            )),
        )
        .unwrap();
        let source = note.source.unwrap();
        assert_eq!(source.url, "https://example.com/a?q=nagi");
        assert!(!source.url.contains("s3cret"));
        assert!(!source.url.contains("pass"));
    }

    #[test]
    fn isolates_every_command_by_workspace() {
        let store = store_with(&["a", "b"]);
        let note_a = create(&store, "a", "Alpha", "from a", None).unwrap();
        let note_b = create(&store, "b", "Beta", "from b", None).unwrap();

        let listed = list(&store, "a").unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, note_a.id);

        let found = search(&store, "a", "from").unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, note_a.id);

        assert!(update(&store, "a", &note_b.id, "Hacked", "no").is_err());
        assert_eq!(list(&store, "b").unwrap()[0].title, "Beta");

        assert!(delete(&store, "a", &note_b.id).is_err());
        assert_eq!(list(&store, "b").unwrap().len(), 1);

        delete(&store, "b", &note_b.id).unwrap();
        assert!(restore(&store, "a", &note_b.id).is_err());
        restore(&store, "b", &note_b.id).unwrap();
        assert_eq!(list(&store, "b").unwrap().len(), 1);

        let dir = tempfile::tempdir().unwrap();
        let count = export(&store, "a", dir.path().to_str().unwrap()).unwrap();
        assert_eq!(count, 1);
        let names: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, ["Alpha.md"]);
        let text = fs::read_to_string(dir.path().join("Alpha.md")).unwrap();
        assert!(text.contains("from a"));
        assert!(!text.contains("from b"));
    }

    #[test]
    fn soft_deletes_and_restores() {
        let store = store_with(&["w"]);
        let note = create(&store, "w", "Keep", "body", None).unwrap();
        delete(&store, "w", &note.id).unwrap();
        assert!(list(&store, "w").unwrap().is_empty());
        assert!(search(&store, "w", "Keep").unwrap().is_empty());
        let restored = restore(&store, "w", &note.id).unwrap();
        assert_eq!(restored.body, "body");
        assert_eq!(list(&store, "w").unwrap().len(), 1);
    }

    #[test]
    fn export_handles_duplicate_titles_reserved_names_and_existing_files() {
        let store = store_with(&["w"]);
        create(&store, "w", "Same", "one", None).unwrap();
        create(&store, "w", "Same", "two", None).unwrap();
        create(&store, "w", "CON", "reserved", None).unwrap();
        create(&store, "w", "NUL", "reserved", None).unwrap();
        create(&store, "w", "trail.", "dots", None).unwrap();
        create(&store, "w", r#"a<b>:c|d?.md"#, "illegal", None).unwrap();
        create(
            &store,
            "w",
            "Sourced",
            "quoted",
            Some(source("https://example.com/p?page=2", "Page title")),
        )
        .unwrap();

        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("Same.md"), "already here").unwrap();
        let count = export(&store, "w", dir.path().to_str().unwrap()).unwrap();
        assert_eq!(count, 7);
        assert_eq!(
            fs::read_to_string(dir.path().join("Same.md")).unwrap(),
            "already here"
        );

        let mut names: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert!(names
            .iter()
            .any(|n| n == "Same (2).md" || n == "Same (3).md"));
        assert!(dir.path().join("Note CON.md").exists());
        assert!(dir.path().join("Note NUL.md").exists());
        assert!(dir.path().join("trail.md").exists());
        assert!(!dir.path().join("CON.md").exists());
        assert!(!dir.path().join("NUL.md").exists());

        let sourced = fs::read_to_string(dir.path().join("Sourced.md")).unwrap();
        assert!(sourced.contains("Page title"));
        assert!(sourced.contains("https://example.com/p?page=2"));
        assert!(sourced.contains("Captured:"));
        assert!(sourced.contains("quoted"));
    }

    #[test]
    fn refuses_oversized_fields() {
        let store = store_with(&["w"]);
        let title = "x".repeat(MAX_TITLE + 1);
        assert!(matches!(
            create(&store, "w", &title, "body", None),
            Err(AppError::Invalid(_))
        ));
        let body = "y".repeat(MAX_BODY + 1);
        assert!(matches!(
            create(&store, "w", "t", &body, None),
            Err(AppError::Invalid(_))
        ));
    }

    #[test]
    fn strips_secret_names_in_any_spelling_but_keeps_ordinary_ones() {
        for name in [
            "authToken",
            "refresh-token",
            "JWT",
            "X-Amz-Credential",
            "sessionKey",
            "code",
        ] {
            let url = format!("https://example.invalid/?{name}=hidden&page=2");
            let clean = clean_source_url(&url).unwrap();
            assert_eq!(clean, "https://example.invalid/?page=2", "{name}");
        }
        let plain = "https://example.invalid/?author=ann&keyword=tea&monkey=1&page=2";
        assert_eq!(clean_source_url(plain).unwrap(), plain);
    }

    #[test]
    fn sanitize_filename_catches_reserved_names_after_truncation_and_spaces() {
        let padded = format!("CON{}x", " ".repeat(MAX_FILENAME));
        assert_eq!(sanitize_filename(&padded), "Note CON");
        assert_eq!(sanitize_filename("CON .txt"), "Note CON .txt");
        assert!(char_len(&sanitize_filename(&format!("CON.{}", "a".repeat(120)))) <= MAX_FILENAME);
    }

    #[test]
    fn a_page_with_a_very_long_title_can_still_be_kept() {
        let source = NoteSource {
            url: "https://example.invalid/".into(),
            title: "é".repeat(512),
            captured_at: 1,
        };
        let kept = clean_source(Some(source)).unwrap().unwrap();
        assert_eq!(kept.title.chars().count(), 500);
    }
}
