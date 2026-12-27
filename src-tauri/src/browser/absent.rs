//! What the system web view has no way to do yet outside Windows. The interface does not offer
//! any of it there, so each of these only says so if it is asked all the same.

use super::Result;
use crate::error::AppError;

fn not_here<T>() -> Result<T> {
    Err(AppError::Unavailable(
        "Nagi can do this on Windows only so far.".into(),
    ))
}

pub mod incognito {
    use super::*;
    use serde_json::Value;
    use tauri::AppHandle;

    #[tauri::command(async)]
    pub fn incognito_page(id: String, action: Value) -> Result<Option<String>> {
        let _ = (id, action);
        not_here()
    }
    pub(crate) fn set_dark(_app: &AppHandle, _dark: bool) {}
}

pub mod outside {
    use super::*;

    #[tauri::command(async)]
    pub fn browser_open_outside(id: String, scheme: String) -> Result<()> {
        let _ = (id, scheme);
        not_here()
    }
}

pub mod trail {
    use super::*;

    #[tauri::command(async)]
    pub fn browser_trail(id: String) -> Result<()> {
        let _ = id;
        not_here()
    }
    #[tauri::command(async)]
    pub fn browser_go_to(id: String, entry: i64) -> Result<()> {
        let _ = (id, entry);
        not_here()
    }
    #[tauri::command(async)]
    pub fn browser_tool(id: String, tool: String) -> Result<()> {
        let _ = (id, tool);
        not_here()
    }
}

pub mod trust {
    use super::*;

    pub(crate) fn went_on(_url: &str) -> bool {
        false
    }
    #[tauri::command(async)]
    pub fn browser_go_anyway(id: String) -> Result<()> {
        let _ = id;
        not_here()
    }
    #[tauri::command(async)]
    pub fn browser_site(id: String) -> Result<()> {
        let _ = id;
        not_here()
    }
    #[tauri::command(async)]
    pub fn browser_clear_site(id: String) -> Result<()> {
        let _ = id;
        not_here()
    }
}
