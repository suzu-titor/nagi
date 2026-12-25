//! Quick notes, tasks, the focus timer and background pictures, each in a file of its
//! own. A file is written beside itself and renamed into place, so it is never half done.
use super::NewTabData;
use crate::{
    error::{AppError, Result},
    store::new_id,
};
use serde_json::Value;
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    State,
};

const LIST_LIMIT: u64 = 512 * 1024;
const PICTURE_LIMIT: u64 = 8 * 1024 * 1024;
const LISTS: [&str; 3] = ["notes", "tasks", "timer"];

pub(super) fn write(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::Internal("That file has no folder.".into()))?;
    fs::create_dir_all(parent)?;
    let temp = parent.join(format!(".{}.tmp", new_id()));
    let saved = (|| {
        let mut file = fs::File::create_new(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if let Err(e) = saved {
        let _ = fs::remove_file(&temp);
        return Err(e.into());
    }
    Ok(())
}

/// The file's bytes, or nothing if there is no such file. Refuses one over `limit`.
pub(super) fn read(path: &Path, limit: u64) -> Result<Option<Vec<u8>>> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let mut bytes = Vec::new();
    // One more than allowed, so a file that is too large is still caught.
    file.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(AppError::Invalid("That file is too large.".into()));
    }
    Ok(Some(bytes))
}

fn list_path(folder: &Path, kind: &str) -> Result<PathBuf> {
    LISTS
        .contains(&kind)
        .then(|| folder.join(format!("{kind}.json")))
        .ok_or_else(|| AppError::Invalid("There is no such list.".into()))
}

fn list_read(folder: &Path, kind: &str) -> Result<Option<Value>> {
    let path = list_path(folder, kind)?;
    let value = read(&path, LIST_LIMIT).and_then(|bytes| {
        bytes
            .map(|b| serde_json::from_slice::<Value>(&b).map_err(AppError::from))
            .transpose()
    });
    match value {
        Ok(value) => Ok(value.filter(Value::is_object)),
        // Kept beside it for the person to look at, never overwritten by the next save.
        Err(AppError::Invalid(_)) => {
            let aside = folder.join(format!("{kind}.damaged.json"));
            fs::rename(&path, &aside)?;
            Err(AppError::Invalid(format!(
                "The saved {kind} could not be read. Nagi kept the old file as {kind}.damaged.json and started again."
            )))
        }
        Err(e) => Err(e),
    }
}

fn list_write(folder: &Path, kind: &str, value: &Value) -> Result<()> {
    let path = list_path(folder, kind)?;
    let bytes = serde_json::to_vec(value)?;
    if !value.is_object() || bytes.len() as u64 > LIST_LIMIT {
        return Err(AppError::Invalid(
            "That is too much to keep on the new tab page.".into(),
        ));
    }
    write(&path, &bytes)
}

#[tauri::command(async)]
pub fn newtab_list_read(data: State<'_, NewTabData>, kind: String) -> Result<Option<Value>> {
    list_read(&data.folder, &kind)
}

#[tauri::command(async)]
pub fn newtab_list_write(data: State<'_, NewTabData>, kind: String, value: Value) -> Result<()> {
    list_write(&data.folder, &kind, &value)
}

/// By what the bytes are, not by what the file was called.
fn extension(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("jpg")
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("webp")
    } else {
        None
    }
}

/// A name this module gave out: an id and a picture ending, never a path.
fn picture_path(folder: &Path, name: &str) -> Result<PathBuf> {
    let ours = name.split_once('.').is_some_and(|(stem, end)| {
        !stem.is_empty()
            && stem.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
            && ["jpg", "png", "webp"].contains(&end)
    });
    ours.then(|| folder.join("pictures").join(name))
        .ok_or_else(|| AppError::Invalid("There is no such picture.".into()))
}

fn picture_save(folder: &Path, bytes: &[u8]) -> Result<String> {
    if bytes.len() as u64 > PICTURE_LIMIT {
        return Err(AppError::Invalid("The picture is larger than 8 MB.".into()));
    }
    let end = extension(bytes)
        .ok_or_else(|| AppError::Invalid("Choose a JPEG, PNG or WebP picture.".into()))?;
    let name = format!("{}.{end}", new_id());
    write(&picture_path(folder, &name)?, bytes)?;
    Ok(name)
}

/// Removes pictures no layout points at any more.
fn picture_prune(folder: &Path, keep: &[String]) -> Result<()> {
    let entries = match fs::read_dir(folder.join("pictures")) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    };
    for entry in entries {
        let entry = entry?;
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if picture_path(folder, &name).is_ok() && !keep.contains(&name) {
            fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}

/// Takes the picture the interface has already sized to the screen, as raw bytes.
#[tauri::command(async)]
pub fn newtab_picture_save(data: State<'_, NewTabData>, request: Request<'_>) -> Result<String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::Invalid("That is not a picture.".into()));
    };
    picture_save(&data.folder, bytes)
}

#[tauri::command(async)]
pub fn newtab_picture_read(data: State<'_, NewTabData>, name: String) -> Result<Response> {
    let bytes = read(&picture_path(&data.folder, &name)?, PICTURE_LIMIT)?
        .ok_or_else(|| AppError::NotFound("That picture is no longer there.".into()))?;
    Ok(Response::new(bytes))
}

#[tauri::command(async)]
pub fn newtab_picture_prune(data: State<'_, NewTabData>, keep: Vec<String>) -> Result<()> {
    picture_prune(&data.folder, &keep)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const JPEG: &[u8] = &[0xff, 0xd8, 0xff, 0xe0, 0, 1];

    #[test]
    fn keeps_a_list_and_leaves_no_leftovers() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(list_read(dir.path(), "notes").unwrap(), None);
        list_write(dir.path(), "notes", &json!({"text": "first"})).unwrap();
        list_write(dir.path(), "notes", &json!({"text": "second"})).unwrap();
        assert_eq!(
            list_read(dir.path(), "notes").unwrap(),
            Some(json!({"text": "second"}))
        );
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn refuses_unknown_lists_and_oversized_ones() {
        let dir = tempfile::tempdir().unwrap();
        for kind in ["", "../notes", "settings", "notes.json"] {
            assert!(list_read(dir.path(), kind).is_err(), "{kind}");
            assert!(list_write(dir.path(), kind, &json!({})).is_err(), "{kind}");
        }
        let huge = json!({"text": "a".repeat(LIST_LIMIT as usize)});
        assert!(list_write(dir.path(), "notes", &huge).is_err());
        assert!(list_write(dir.path(), "notes", &json!([1])).is_err());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn sets_a_damaged_list_aside_instead_of_overwriting_it() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("tasks.json"), "{broken").unwrap();
        let said = list_read(dir.path(), "tasks").unwrap_err().to_string();
        assert!(said.contains("tasks.damaged.json"), "{said}");
        assert_eq!(
            fs::read_to_string(dir.path().join("tasks.damaged.json")).unwrap(),
            "{broken"
        );
        assert_eq!(list_read(dir.path(), "tasks").unwrap(), None);
    }

    #[test]
    fn stores_only_pictures_and_only_by_its_own_names() {
        let dir = tempfile::tempdir().unwrap();
        let name = picture_save(dir.path(), JPEG).unwrap();
        assert!(name.ends_with(".jpg"));
        let path = picture_path(dir.path(), &name).unwrap();
        assert_eq!(read(&path, PICTURE_LIMIT).unwrap().unwrap(), JPEG);
        for bad in [&b"<svg/>"[..], b"GIF89a", b""] {
            assert!(picture_save(dir.path(), bad).is_err());
        }
        let mut big = JPEG.to_vec();
        big.resize(PICTURE_LIMIT as usize + 1, 0);
        assert!(picture_save(dir.path(), &big)
            .unwrap_err()
            .to_string()
            .contains("8 MB"));
        for name in [
            "..\\nagi.db",
            "../x.jpg",
            "a.svg",
            ".jpg",
            "C:\\x.jpg",
            "ab",
        ] {
            assert!(picture_path(dir.path(), name).is_err(), "{name}");
        }
    }

    #[test]
    fn prunes_pictures_no_layout_uses() {
        let dir = tempfile::tempdir().unwrap();
        picture_prune(dir.path(), &[]).unwrap();
        let kept = picture_save(dir.path(), JPEG).unwrap();
        let gone = picture_save(dir.path(), JPEG).unwrap();
        let other = dir.path().join("pictures").join("readme.txt");
        fs::write(&other, "not ours").unwrap();
        picture_prune(dir.path(), std::slice::from_ref(&kept)).unwrap();
        assert!(picture_path(dir.path(), &kept).unwrap().exists());
        assert!(!picture_path(dir.path(), &gone).unwrap().exists());
        assert!(other.exists(), "only pictures are removed");
    }
}
