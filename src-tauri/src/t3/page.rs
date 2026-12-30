//! The page a conversation in Build made, for a tab of Nagi. Build only says which conversation
//! and which file. The folder is found here: the project's own, or the copy the conversation works
//! in, and only one that Build itself made.
use super::server;
use crate::{
    agent::Agents,
    error::{AppError, Result},
    files,
    store::Store,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Url};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    workspace_id: String,
    url: String,
}

fn refused() -> AppError {
    AppError::Forbidden("Only a page of this project can be opened.".into())
}

/// The conversation and the file that an address like `/nagi/page?thread=…&path=…` asks for.
pub fn asked(url: &Url) -> Option<(String, String)> {
    if url.path() != "/nagi/page" {
        return None;
    }
    let value = |name: &str| {
        let mut pairs = url.query_pairs();
        pairs
            .find(|(key, _)| key == name)
            .map(|(_, v)| v.into_owned())
    };
    Some((value("thread")?, value("path")?))
}

/// The parts of a path inside the project. Nothing that leads out of it or to a hidden file.
fn parts(path: &str) -> Result<Vec<&str>> {
    let parts: Vec<&str> = path.split(['/', '\\']).collect();
    let fine = |part: &str| {
        !part.is_empty() && !part.starts_with('.') && !part.contains([':', '\0', '\n', '\r'])
    };
    if path.len() > 1_000 || !parts.iter().all(|part| fine(part)) {
        return Err(refused());
    }
    Ok(parts)
}

/// A copy of the project, if it is one that Build made.
fn copy_in(own: &Path, copy: &Path) -> Result<PathBuf> {
    let gone = |_| AppError::NotFound("The copy with that page is no longer there.".into());
    let (own, copy) = (
        std::fs::canonicalize(own).map_err(gone)?,
        std::fs::canonicalize(copy).map_err(gone)?,
    );
    if copy == own || !copy.starts_with(&own) {
        return Err(refused());
    }
    Ok(copy)
}

/// Whether a folder is a copy of a project that Build made.
pub fn is_copy(app: &AppHandle, folder: &Path) -> bool {
    copy_in(&server::copies(app), folder).is_ok_and(|copy| copy == folder)
}

fn address(origin: &str, parts: &[&str]) -> Result<String> {
    let mut url: Url = origin
        .parse()
        .map_err(|_| AppError::Internal("The page has no address.".into()))?;
    if let Ok(mut path) = url.path_segments_mut() {
        path.clear().extend(parts);
    }
    Ok(url.into())
}

pub fn open(app: &AppHandle, thread: &str, path: &str) -> Result<Page> {
    let parts = parts(path)?;
    let store = app.state::<Store>();
    let live = server::reach(app)?;
    let body = json!({ "type": "folder", "threadId": thread });
    let said: Value = server::post(&live, "/api/nagi/thread", &body)?;
    let gone = || AppError::NotFound("That conversation is no longer in Build.".into());
    let project = said["projectId"].as_str().ok_or_else(gone)?;
    let workspace_id = server::workspace_of(app, project).ok_or_else(gone)?;
    files::require_trusted(&store, &workspace_id)?;
    let root = match said["copy"].as_str() {
        None => files::project_root(&store, &workspace_id)?,
        Some(copy) => copy_in(&server::copies(app), Path::new(copy))?,
    };
    let file = files::resolve(&root, &parts.join("/"))?;
    if !file.is_file() {
        return Err(AppError::NotFound("That page is no longer there.".into()));
    }
    let agents = app.state::<Agents>();
    let url = address(&agents.previews().folder(&workspace_id, &root)?, &parts)?;
    Ok(Page { workspace_id, url })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asks_for_a_conversation_and_a_file() {
        let url = |text: &str| text.parse::<Url>().unwrap();
        let own = "http://127.0.0.1:4100";
        let said = asked(&url(&format!(
            "{own}/nagi/page?thread=a&path=sub%20dir%2Fgarden.html"
        )));
        assert_eq!(said, Some(("a".into(), "sub dir/garden.html".into())));
        assert_eq!(asked(&url(&format!("{own}/nagi/page?thread=a"))), None);
        assert_eq!(
            asked(&url(&format!("{own}/nagi/pages?thread=a&path=b"))),
            None
        );
    }

    #[test]
    fn takes_only_paths_inside_the_project() {
        assert_eq!(parts("site/index.html").unwrap(), ["site", "index.html"]);
        for bad in [
            "",
            "../secret.html",
            "site/../../secret.html",
            r"..\secret.html",
            "/etc/page.html",
            r"\\server\share\page.html",
            "C:/Windows/page.html",
            r"C:\Windows\page.html",
            "file:///C:/page.html",
            "https://example.com/page.html",
            "javascript:alert(1)",
            "page.html:stream",
            ".env",
            ".git/config",
            "site//page.html",
        ] {
            assert!(parts(bad).is_err(), "{bad} was taken");
        }
    }

    #[test]
    fn takes_only_copies_that_build_made() {
        let dir = tempfile::tempdir().unwrap();
        let own = dir.path().join("worktrees");
        let copy = own.join("sample/one");
        let other = dir.path().join("worktrees-other");
        for folder in [&copy, &other] {
            std::fs::create_dir_all(folder).unwrap();
        }
        assert!(copy_in(&own, &copy).is_ok());
        assert!(copy_in(&own, &own).is_err());
        assert!(copy_in(&own, &other).is_err());
        assert!(copy_in(&own, &copy.join("../../../worktrees-other")).is_err());
        assert!(copy_in(&own, &own.join("gone")).is_err());
    }

    #[test]
    fn the_address_stays_on_its_server() {
        let at = |parts: &[&str]| address("http://127.0.0.1:4200/", parts).unwrap();
        assert_eq!(
            at(&["a b", "x?y#z.html"]),
            "http://127.0.0.1:4200/a%20b/x%3Fy%23z.html"
        );
        assert_eq!(
            at(&["@evil.example"]),
            "http://127.0.0.1:4200/@evil.example"
        );
    }
}
