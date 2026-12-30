//! The Obsidian vaults on this computer. Only the list of vaults that Obsidian keeps is read,
//! and of that only where each one is.
use crate::{error::Result, notes, store::Store};
use serde::Serialize;
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::State;

const MOST: usize = 20;
/// A list of a few folders. Anything this long is something else.
const LARGEST_LIST: u64 = 1024 * 1024;

#[derive(Debug, Serialize)]
pub struct Vault {
    name: String,
    path: String,
    /// Some of its pages are in Nagi already.
    brought: bool,
}

/// The folders in the list that are still there.
fn folders(list: &Path) -> Vec<PathBuf> {
    let size = fs::metadata(list).map(|m| m.len());
    if !size.is_ok_and(|bytes| bytes <= LARGEST_LIST) {
        return Vec::new();
    }
    let Some(read) = fs::read(list)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
    else {
        return Vec::new();
    };
    let Some(vaults) = read.get("vaults").and_then(Value::as_object) else {
        return Vec::new();
    };
    let mut out: Vec<PathBuf> = vaults
        .values()
        .filter_map(|vault| vault.get("path")?.as_str())
        .map(PathBuf::from)
        .filter(|path| path.is_absolute() && path.file_name().is_some() && path.is_dir())
        .collect();
    let key = |p: &PathBuf| p.to_string_lossy().to_lowercase();
    out.sort_by_key(|p| {
        (
            p.file_name().map(|n| n.to_string_lossy().to_lowercase()),
            key(p),
        )
    });
    out.dedup_by_key(|p| key(p));
    out.truncate(MOST);
    out
}

fn found(store: &Store, list: &Path) -> Result<Vec<Vault>> {
    folders(list)
        .into_iter()
        .map(|path| {
            Ok(Vault {
                name: path
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                brought: notes::brought_from_folder(store, &path)?,
                path: path.to_string_lossy().into_owned(),
            })
        })
        .collect()
}

#[tauri::command(async)]
pub fn bring_vaults(store: State<'_, Store>) -> Result<Vec<Vault>> {
    let Some(roaming) = std::env::var_os("APPDATA").filter(|v| !v.is_empty()) else {
        return Ok(Vec::new());
    };
    found(
        &store,
        &PathBuf::from(roaming).join("obsidian/obsidian.json"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_the_vaults_that_are_still_there_are_named() {
        let temp = tempfile::tempdir().unwrap();
        let list = temp.path().join("obsidian.json");
        let (study, diary) = (temp.path().join("Study"), temp.path().join("diary"));
        fs::create_dir_all(&study).unwrap();
        fs::create_dir_all(&diary).unwrap();
        let vaults = json!({
            "a": { "path": study, "ts": 1, "open": true },
            "b": { "path": temp.path().join("gone") },
            "c": { "path": "relative/folder" },
            "d": { "path": 7 },
            "e": "nonsense",
            "f": { "path": diary },
            "g": { "path": study },
        });
        fs::write(&list, json!({ "vaults": vaults }).to_string()).unwrap();
        assert_eq!(folders(&list), [diary, study]);

        for broken in ["", "not json", "[]", r#"{"vaults": 4}"#] {
            fs::write(&list, broken).unwrap();
            assert!(folders(&list).is_empty(), "{broken}");
        }
        assert!(folders(&temp.path().join("none.json")).is_empty());

        let many: serde_json::Map<String, Value> = (0..30)
            .map(|n| {
                let vault = temp.path().join(format!("v{n:02}"));
                fs::create_dir_all(&vault).unwrap();
                (n.to_string(), json!({ "path": vault }))
            })
            .collect();
        fs::write(&list, json!({ "vaults": many }).to_string()).unwrap();
        assert_eq!(folders(&list).len(), MOST);
    }
}
