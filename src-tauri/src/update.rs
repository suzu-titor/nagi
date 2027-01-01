//! New versions of Nagi. The list of releases on GitHub is asked for one small file that names
//! the newest. An installer is only run if it carries the signature of Nagi's own key, for the
//! version it claims to be, and only when the person says so.
use crate::error::{AppError, Result};
use serde::Serialize;
use std::sync::{mpsc, Mutex, MutexGuard};
#[cfg(feature = "cef")]
use tauri::Manager as _;
use tauri::{AppHandle, State};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

/// Notes are shown as plain text, and need no more room than this.
const MAX_NOTES: usize = 4000;

#[derive(Default)]
struct Found {
    update: Option<Update>,
    /// The installer, once all of it is here and its signature is right.
    installer: Option<Vec<u8>>,
}
#[derive(Default)]
pub struct Updates(Mutex<Found>);

impl Updates {
    fn lock(&self) -> MutexGuard<'_, Found> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewVersion {
    pub version: String,
    pub notes: String,
    /// The installer is here and can run.
    pub ready: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub current: String,
    pub found: Option<NewVersion>,
}

fn status(app: &AppHandle, updates: &Updates) -> UpdateStatus {
    let found = updates.lock();
    UpdateStatus {
        current: app.package_info().version.to_string(),
        found: found.update.as_ref().map(|u| NewVersion {
            version: u.version.clone(),
            notes: plain(u.body.as_deref().unwrap_or_default()),
            ready: found.installer.is_some(),
        }),
    }
}

fn plain(notes: &str) -> String {
    let kept: String = notes
        .chars()
        .filter(|c| *c == '\n' || !c.is_control())
        .take(MAX_NOTES)
        .collect();
    kept.trim().to_owned()
}

fn explain(error: &Error) -> AppError {
    match error {
        Error::Reqwest(_) | Error::Network(_) | Error::ReleaseNotFound => {
            AppError::Unavailable("Couldn't reach GitHub. Check your connection.".into())
        }
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::MissingSignedVersion
        | Error::SignedVersionMismatch { .. } => AppError::Forbidden(
            "The new version is not signed by Nagi, so it was thrown away.".into(),
        ),
        _ => AppError::Internal("The update could not be prepared. Try again later.".into()),
    }
}

/// A run with its own data folder is a separate copy, such as a test. It must never replace the
/// installed Nagi. Development builds can be pointed at a server of their own to test this.
fn elsewhere() -> Option<url::Url> {
    if !cfg!(debug_assertions) {
        return None;
    }
    std::env::var("NAGI_UPDATE_URL").ok()?.parse().ok()
}
fn separate_copy() -> bool {
    std::env::var_os("NAGI_DATA_DIR").is_some()
}

#[tauri::command]
pub fn update_status(app: AppHandle, updates: State<'_, Updates>) -> UpdateStatus {
    status(&app, &updates)
}

#[tauri::command]
pub async fn update_check(app: AppHandle, updates: State<'_, Updates>) -> Result<UpdateStatus> {
    let elsewhere = elsewhere();
    if separate_copy() && elsewhere.is_none() {
        return Ok(status(&app, &updates));
    }
    let closing = app.clone();
    let mut builder = app.updater_builder().on_before_exit(move || {
        // Here, and not on the main thread, which what it waits for needs.
        crate::leave(&closing);
        // The parts that end with Nagi belong to the main thread.
        let (done, wait) = mpsc::channel();
        let app = closing.clone();
        let _ = closing.run_on_main_thread(move || {
            crate::shut(&app);
            let _ = done.send(());
        });
        let _ = wait.recv_timeout(std::time::Duration::from_secs(8));
    });
    if let Some(url) = elsewhere {
        builder = builder.endpoints(vec![url]).map_err(|e| explain(&e))?;
    }
    let newest = builder
        .build()
        .map_err(|e| explain(&e))?
        .check()
        .await
        .map_err(|e| explain(&e))?;
    {
        let mut found = updates.lock();
        let same = found.update.as_ref().map(|u| &u.version) == newest.as_ref().map(|u| &u.version);
        if !same {
            found.installer = None;
        }
        found.update = newest;
    }
    Ok(status(&app, &updates))
}

/// Fetches the installer. Its signature is checked before anything is kept.
#[tauri::command]
pub async fn update_fetch(app: AppHandle, updates: State<'_, Updates>) -> Result<UpdateStatus> {
    let update = updates
        .lock()
        .update
        .clone()
        .ok_or_else(|| AppError::NotFound("There is no new version.".into()))?;
    let (mut got, mut told) = (0u64, 0u64);
    let installer = update
        .download(
            |size, total| {
                got += size as u64;
                let percent = total.map_or(0, |t| got * 100 / t.max(1));
                if percent > told {
                    told = percent;
                    crate::windowing::tell(&app, "update:progress", percent.min(100));
                }
            },
            || {},
        )
        .await
        .map_err(|e| explain(&e))?;
    {
        let mut found = updates.lock();
        if found.update.as_ref().map(|u| &u.version) == Some(&update.version) {
            found.installer = Some(installer);
        }
    }
    Ok(status(&app, &updates))
}

/// Closes Nagi and runs the installer, which opens the new version. Call only after everything
/// is saved. This only returns if it could not begin.
#[tauri::command(async)]
pub fn update_install(updates: State<'_, Updates>) -> Result<()> {
    let (update, installer) = {
        let found = updates.lock();
        match (&found.update, &found.installer) {
            (Some(update), Some(installer)) => (update.clone(), installer.clone()),
            _ => return Err(AppError::NotFound("The update is not here yet.".into())),
        }
    };
    update.install(installer).map_err(|e| explain(&e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notes_are_plain_and_short() {
        assert_eq!(plain("  New\u{7}\nBetter\u{1b}[0m \n"), "New\nBetter[0m");
        assert_eq!(plain(&"é".repeat(9000)).chars().count(), MAX_NOTES);
    }
}
