//! Pictures and files added to a message for Build. Nagi keeps the bytes, so a message can
//! wait, survive a restart and be sent again. They are read and handed on, never run.
use crate::{
    error::{AppError, Result},
    files::plain,
    store::{new_id, now_ms, Store},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use std::path::PathBuf;
use tauri::State;

const MB: usize = 1024 * 1024;
const MAX_PICTURE: usize = 10 * MB;
const MAX_FILE: usize = 25 * MB;
/// A file that no message mentions goes after this long. Until then an undo can want it.
const UNUSED_KEPT: i64 = 7 * 24 * 60 * 60 * 1000;

#[derive(Debug, Clone)]
pub struct Kept {
    pub id: String,
    pub name: String,
    /// One of the kinds every assistant can look at, or something else to be read as a file.
    pub kind: String,
    pub path: PathBuf,
}

impl Kept {
    pub fn is_picture(&self) -> bool {
        self.kind.starts_with("image/")
    }
    pub fn base64(&self) -> Result<String> {
        Ok(STANDARD.encode(std::fs::read(&self.path)?))
    }
    /// The only folder an assistant needs for it. Nothing else lies in there.
    pub fn folder(&self) -> PathBuf {
        plain(self.path.parent().unwrap_or(&self.path))
    }
}

#[derive(Debug, Serialize)]
pub struct Receipt {
    pub id: String,
    pub bytes: usize,
}

/// What the bytes are, whatever the page says they are.
fn picture(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n', ..] => Some("image/png"),
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

/// A name that is safe on every disk and says as much as it can.
fn file_name(name: &str) -> String {
    let safe: String = name
        .chars()
        .map(|c| {
            let odd = c.is_control() || "<>:\"/\\|?*%!&^`$@".contains(c);
            if odd {
                '_'
            } else {
                c
            }
        })
        .collect();
    let safe = safe.trim_matches([' ', '.']);
    let (stem, end) = safe.rsplit_once('.').unwrap_or((safe, ""));
    let end: String = end
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .take(12)
        .collect();
    let stem: String = stem.chars().take(80).collect();
    // Windows gives names such as "con" to devices, so none is ever alone.
    let stem = if stem.trim().is_empty() {
        "file".into()
    } else {
        stem
    };
    let device = ["con", "prn", "aux", "nul"].contains(&&*stem.to_lowercase())
        || (stem.len() == 4
            && ["com", "lpt"]
                .iter()
                .any(|d| stem.to_lowercase().starts_with(d)));
    let stem = if device { format!("file-{stem}") } else { stem };
    if end.is_empty() {
        stem
    } else {
        format!("{stem}.{end}")
    }
}

pub fn keep(store: &Store, name: &str, kind: &str, data: &str) -> Result<Receipt> {
    // Measured before it is unpacked.
    if data.len() > MAX_FILE / 3 * 4 + 8 {
        return Err(AppError::Invalid("Files can be up to 25 MB.".into()));
    }
    let bytes = STANDARD
        .decode(data)
        .map_err(|_| AppError::Invalid("That file arrived damaged. Add it again.".into()))?;
    let found = picture(&bytes);
    if bytes.len() > MAX_FILE || (found.is_some() && bytes.len() > MAX_PICTURE) {
        return Err(AppError::Invalid(
            "Pictures can be up to 10 MB, and other files up to 25 MB.".into(),
        ));
    }
    if found.is_none() && ["image/png", "image/jpeg", "image/gif", "image/webp"].contains(&kind) {
        return Err(AppError::Invalid("That picture can't be read.".into()));
    }
    let kind = found.unwrap_or("application/octet-stream");
    let id = new_id();
    let folder = store.1.join("uploads").join(&id);
    std::fs::create_dir_all(&folder)?;
    let file = file_name(name);
    let kept = std::fs::write(folder.join(&file), &bytes)
        .map_err(AppError::from)
        .and_then(|()| {
            store.conn().execute(
            "INSERT INTO uploads (id, name, type, bytes, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, file, kind, bytes.len() as i64, now_ms()],
        )?;
            Ok(())
        });
    if let Err(e) = kept {
        let _ = std::fs::remove_dir_all(&folder);
        return Err(e);
    }
    Ok(Receipt {
        id,
        bytes: bytes.len(),
    })
}

pub fn find(store: &Store, id: &str) -> Result<Kept> {
    let gone = || AppError::NotFound("An added file is gone. Take it off and add it again.".into());
    let (name, kind): (String, String) = store
        .conn()
        .query_row("SELECT name, type FROM uploads WHERE id = ?1", [id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .optional()?
        .ok_or_else(gone)?;
    let path = store.1.join("uploads").join(id).join(&name);
    if !path.is_file() {
        return Err(gone());
    }
    Ok(Kept {
        id: id.into(),
        name,
        kind,
        path,
    })
}

/// Removes what no message, draft or waiting message mentions any more. It reads through every
/// message, so it goes one file at a time and lets everything else at the store in between.
pub fn tidy(store: &Store) -> Result<()> {
    let old: Vec<String> = {
        let db = store.conn();
        let mut query = db.prepare("SELECT id FROM uploads WHERE created_at < ?1")?;
        let rows = query.query_map([now_ms() - UNUSED_KEPT], |r| r.get(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for id in old {
        remove_unused(store, &id)?;
        std::thread::yield_now();
    }
    Ok(())
}

fn remove_unused(store: &Store, id: &str) -> Result<()> {
    // Held to the end, so that nothing can mention it between the look and the removal.
    let db = store.conn();
    let used: bool = db.query_row(
        "SELECT EXISTS (SELECT 1 FROM agent_runs WHERE instr(context, ?1))
             OR EXISTS (SELECT 1 FROM threads WHERE instr(draft, ?1))
             OR EXISTS (SELECT 1 FROM waiting_messages WHERE instr(context, ?1))
             OR EXISTS (SELECT 1 FROM sessions WHERE instr(state, ?1))",
        [id],
        |r| r.get(0),
    )?;
    let folder = store.1.join("uploads").join(id);
    if !used && (!folder.exists() || std::fs::remove_dir_all(&folder).is_ok()) {
        db.execute("DELETE FROM uploads WHERE id = ?1", [id])?;
    }
    Ok(())
}

/// Tidies once the window has long been there, and out of its way.
pub fn tidy_later(app: tauri::AppHandle) {
    use tauri::Manager;
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(30));
        let _ = tidy(&app.state::<Store>());
    });
}

#[tauri::command(async)]
pub fn upload_keep(
    store: State<'_, Store>,
    name: String,
    r#type: String,
    data: String,
) -> Result<Receipt> {
    keep(&store, &name, &r#type, &data)
}

#[tauri::command(async)]
pub fn upload_show(store: State<'_, Store>, id: String) -> Result<String> {
    let kept = find(&store, &id)?;
    Ok(format!("data:{};base64,{}", kept.kind, kept.base64()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nrest";

    fn store() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("nagi.db")).unwrap();
        (dir, store)
    }

    #[test]
    fn a_picture_is_kept_and_shown_as_what_it_is() {
        let (_dir, store) = store();
        let sent = STANDARD.encode(PNG);
        let kept = keep(&store, "..\\..\\my: shot.png", "text/html", &sent).unwrap();
        assert_eq!(kept.bytes, PNG.len());
        let found = find(&store, &kept.id).unwrap();
        assert!(found.is_picture());
        assert_eq!(found.kind, "image/png");
        assert!(found
            .path
            .starts_with(store.1.join("uploads").join(&kept.id)));
        assert_eq!(found.base64().unwrap(), sent);
        assert!(find(&store, "..").is_err());
        assert!(keep(&store, "x.png", "image/png", &STANDARD.encode("no picture")).is_err());
        assert!(keep(&store, "x", "", "not base64!").is_err());
    }

    #[test]
    fn a_name_can_not_lead_anywhere_else() {
        for (name, safe) in [
            ("../../a.txt", "_.._a.txt"),
            ("con.txt", "file-con.txt"),
            ("COM1", "file-COM1"),
            ("", "file"),
            ("a%PATH%&b.cmd", "a_PATH__b.cmd"),
            ("Zeichnung für Ämter.pdf", "Zeichnung für Ämter.pdf"),
        ] {
            assert_eq!(file_name(name), safe, "{name}");
        }
    }

    #[test]
    fn only_old_files_that_nothing_mentions_are_removed() {
        let (_dir, store) = store();
        let add = || keep(&store, "a.txt", "text/plain", "aGk=").unwrap().id;
        let (new, used, old) = (add(), add(), add());
        let db = store.conn();
        db.execute("UPDATE uploads SET created_at = 1 WHERE id != ?1", [&new])
            .unwrap();
        db.execute_batch(&format!(
            "INSERT INTO workspaces (id, name, trusted, created_at, last_opened_at)
               VALUES ('w', 'W', 1, 1, 1);
             INSERT INTO threads (id, workspace_id, title, draft, created_at, updated_at)
               VALUES ('t', 'w', 'T', '{{\"id\":\"{used}\"}}', 1, 1);"
        ))
        .unwrap();
        drop(db);
        tidy(&store).unwrap();
        assert!(find(&store, &new).is_ok() && find(&store, &used).is_ok());
        assert!(find(&store, &old).is_err());
        assert!(!store.1.join("uploads").join(&old).exists());
    }
}
