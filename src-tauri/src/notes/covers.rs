//! Pictures on notebook covers. The interface makes them small first. They are
//! kept as files of Nagi's own, and the database knows only their names.
use super::{load_notebook, missing_notebook, require_workspace, Notebook};
use crate::{
    error::{AppError, Result},
    store::{new_id, now_ms, Store},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension};
use std::{collections::HashSet, fs, path::PathBuf};
use tauri::State;

const MAX_PICTURE: usize = 2 * 1024 * 1024;

fn folder(store: &Store) -> PathBuf {
    store.1.join("covers")
}

/// The file ending of a picture, told from its first bytes.
fn kind(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("webp")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("jpeg")
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else {
        None
    }
}

pub fn set_picture(
    store: &Store,
    workspace_id: &str,
    id: &str,
    data: Option<&str>,
) -> Result<Notebook> {
    let picture = data.map(decode).transpose()?;
    let conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    load_notebook(&conn, workspace_id, id, false)?;
    let name = match picture {
        Some((kind, bytes)) => {
            let name = format!("{}.{kind}", new_id());
            fs::create_dir_all(folder(store))?;
            fs::write(folder(store).join(&name), bytes)?;
            Some(name)
        }
        None => None,
    };
    conn.execute(
        "UPDATE notebooks SET picture = ?1, updated_at = ?2 WHERE id = ?3 AND workspace_id = ?4",
        params![name, now_ms(), id, workspace_id],
    )?;
    sweep(store, &conn);
    load_notebook(&conn, workspace_id, id, false)
}

fn decode(data: &str) -> Result<(&'static str, Vec<u8>)> {
    let refused = || AppError::Invalid("Choose a PNG, JPEG or WebP picture.".into());
    if data.len() > MAX_PICTURE * 4 / 3 + 4 {
        return Err(AppError::Invalid("That picture is too large.".into()));
    }
    let bytes = STANDARD.decode(data).map_err(|_| refused())?;
    Ok((kind(&bytes).ok_or_else(refused)?, bytes))
}

/// Copies a cover picture file under a fresh name for a copied notebook.
/// Returns None if the original file is missing on disk.
pub(crate) fn copy_picture(store: &Store, name: &str) -> Result<Option<String>> {
    let source = folder(store).join(name);
    let Ok(bytes) = fs::read(&source) else {
        return Ok(None);
    };
    let Some(ext) = kind(&bytes) else {
        return Ok(None);
    };
    let fresh = format!("{}.{ext}", new_id());
    fs::create_dir_all(folder(store))?;
    fs::write(folder(store).join(&fresh), bytes)?;
    Ok(Some(fresh))
}

/// Removes pictures that no notebook has any more. A deleted notebook can come
/// back, so it still counts. What cannot be removed now is tried again later.
pub(crate) fn sweep(store: &Store, conn: &Connection) {
    let Ok(entries) = fs::read_dir(folder(store)) else {
        return;
    };
    let used: rusqlite::Result<HashSet<String>> = conn
        .prepare("SELECT picture FROM notebooks WHERE picture IS NOT NULL")
        .and_then(|mut all| all.query_map([], |row| row.get(0))?.collect());
    let Ok(used) = used else { return };
    for entry in entries.flatten() {
        if !used.contains(entry.file_name().to_string_lossy().as_ref()) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// The picture as a data address, or None when there is none or its file is gone.
pub fn picture(store: &Store, workspace_id: &str, id: &str) -> Result<Option<String>> {
    let name: Option<String> = store
        .conn()
        .query_row(
            "SELECT picture FROM notebooks WHERE id = ?1 AND workspace_id = ?2",
            params![id, workspace_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(missing_notebook)?;
    let bytes = name.and_then(|name| fs::read(folder(store).join(name)).ok());
    Ok(bytes.and_then(|bytes| {
        let kind = kind(&bytes)?;
        Some(format!(
            "data:image/{kind};base64,{}",
            STANDARD.encode(bytes)
        ))
    }))
}

/// `data` is base64. None takes the picture off.
#[tauri::command(async)]
pub fn notebook_set_picture(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    data: Option<String>,
) -> Result<Notebook> {
    set_picture(&store, &workspace_id, &id, data.as_deref())
}

#[tauri::command(async)]
pub fn notebook_picture(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
) -> Result<Option<String>> {
    picture(&store, &workspace_id, &id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notes::{notebook_create_one, notebook_delete_one, notebook_restore_one, Cover};

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nnot much of a picture";

    fn files(store: &Store) -> usize {
        fs::read_dir(folder(store)).map_or(0, |all| all.count())
    }

    #[test]
    fn a_picture_is_a_file_that_leaves_with_its_last_notebook() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("nagi.db")).unwrap();
        for id in ["w", "other"] {
            store
                .conn()
                .execute(
                    "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
                     VALUES (?1, ?1, NULL, 0, 1, 1)",
                    [id],
                )
                .unwrap();
        }
        let book = notebook_create_one(&store, "w", "Sea", Cover::cloth("blue", "wave")).unwrap();
        assert_eq!(picture(&store, "w", &book.id).unwrap(), None);

        let data = STANDARD.encode(PNG);
        let first = set_picture(&store, "w", &book.id, Some(&data)).unwrap();
        assert!(!first.picture.as_deref().unwrap().contains(['/', '\\']));
        let shown = picture(&store, "w", &book.id).unwrap().unwrap();
        assert_eq!(shown, format!("data:image/png;base64,{data}"));
        assert!(picture(&store, "other", &book.id).is_err());
        assert!(set_picture(&store, "other", &book.id, None).is_err());

        let second = set_picture(&store, "w", &book.id, Some(&data)).unwrap();
        assert_ne!(first.picture, second.picture);
        assert_eq!(files(&store), 1, "the old picture is gone");

        for refused in [STANDARD.encode(b"<svg/>"), "not base64!".into()] {
            assert!(set_picture(&store, "w", &book.id, Some(&refused)).is_err());
        }
        notebook_delete_one(&store, "w", &book.id).unwrap();
        sweep(&store, &store.conn());
        assert_eq!(files(&store), 1, "undo brings the picture back too");
        let back = notebook_restore_one(&store, "w", &book.id).unwrap();
        assert_eq!(back.picture, second.picture);
        set_picture(&store, "w", &book.id, None).unwrap();
        assert_eq!(files(&store), 0);
    }
}
