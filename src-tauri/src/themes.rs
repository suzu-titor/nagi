//! Theme files, in and out. The file dialog opens here, so the interface never names a
//! path: it can only read or write the one file the person picks. What is in a theme is
//! checked by the interface (`parseTheme`); here it is only small text.
use crate::{
    error::{AppError, Result},
    MAIN_WINDOW,
};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath};

const MAX_BYTES: u64 = 64 * 1024;
const EXTENSION: &str = "nagitheme";

fn too_large() -> AppError {
    AppError::Invalid("The file is larger than 64 KB, so it is not a theme.".into())
}

fn read(path: &Path) -> Result<String> {
    let file = fs::File::open(path)
        .map_err(|_| AppError::NotFound("That file could not be opened.".into()))?;
    if !file.metadata()?.is_file() {
        return Err(AppError::Invalid("That is not a file.".into()));
    }
    let mut bytes = Vec::new();
    // Read one more than allowed, so a file that grows is still caught.
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(too_large());
    }
    String::from_utf8(bytes)
        .map_err(|_| AppError::Invalid("The file is not a theme file. It is not text.".into()))
}

/// Writes through a temporary file, so an old theme file is never left half replaced.
fn write(path: &Path, text: &str) -> Result<()> {
    if text.len() as u64 > MAX_BYTES {
        return Err(too_large());
    }
    let looks_like_a_theme = serde_json::from_str::<serde_json::Value>(text)
        .is_ok_and(|v| v.get("nagiTheme").is_some() && v.get("theme").is_some());
    if !looks_like_a_theme {
        return Err(AppError::Invalid("That is not a theme.".into()));
    }
    let parent = path
        .parent()
        .ok_or_else(|| AppError::Invalid("Choose a folder to save the theme in.".into()))?;
    let temp = parent.join(format!(".nagi-{}.tmp", crate::store::new_id()));
    let saved = (|| {
        let mut file = fs::File::create_new(&temp)?;
        file.write_all(text.as_bytes())?;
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

/// A file name Windows accepts, from whatever the theme is called.
fn file_name(name: &str) -> String {
    let kept: String = name
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_'))
        .take(60)
        .collect();
    let kept = kept.trim();
    let reserved = ["con", "prn", "aux", "nul"]
        .iter()
        .any(|r| kept.eq_ignore_ascii_case(r))
        || (kept.len() == 4
            && ["com", "lpt"]
                .iter()
                .any(|r| kept.to_ascii_lowercase().starts_with(r))
            && kept.ends_with(|c: char| c.is_ascii_digit()));
    let stem = if kept.is_empty() || reserved {
        "theme"
    } else {
        kept
    };
    format!("{stem}.{EXTENSION}")
}

fn dialog(app: &AppHandle, title: &str) -> FileDialogBuilder<crate::engine::Engine> {
    let builder = app
        .dialog()
        .file()
        .set_title(title)
        .add_filter("Nagi theme", &[EXTENSION]);
    match app.get_window(MAIN_WINDOW) {
        Some(window) => builder.set_parent(&window),
        None => builder,
    }
}

fn local(picked: Option<FilePath>) -> Result<Option<PathBuf>> {
    picked
        .map(|p| {
            p.into_path()
                .map_err(|_| AppError::Invalid("Choose a file on this computer.".into()))
        })
        .transpose()
}

/// The text of the theme file the person picks, or nothing if they cancel.
#[tauri::command(async)]
pub fn theme_import(app: AppHandle) -> Result<Option<String>> {
    let picked = local(dialog(&app, "Import a theme").blocking_pick_file())?;
    picked.map(|path| read(&path)).transpose()
}

/// Saves a theme where the person says. False if they cancel.
#[tauri::command(async)]
pub fn theme_export(app: AppHandle, name: String, text: String) -> Result<bool> {
    let picked = local(
        dialog(&app, "Export this theme")
            .set_file_name(file_name(&name))
            .blocking_save_file(),
    )?;
    let Some(mut path) = picked else {
        return Ok(false);
    };
    if path.extension().is_none() {
        path.set_extension(EXTENSION);
    }
    write(&path, &text)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    const THEME: &str = r#"{"nagiTheme":1,"theme":{}}"#;

    #[test]
    fn writes_a_theme_and_reads_it_back() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mine.nagitheme");
        write(&path, THEME).unwrap();
        write(&path, THEME).unwrap();
        assert_eq!(read(&path).unwrap(), THEME);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1, "no leftovers");
    }

    #[test]
    fn refuses_files_that_are_too_big_or_not_text() {
        let dir = tempfile::tempdir().unwrap();
        let big = dir.path().join("big.nagitheme");
        fs::write(&big, vec![b' '; MAX_BYTES as usize + 1]).unwrap();
        assert!(read(&big).unwrap_err().to_string().contains("64 KB"));
        fs::write(&big, vec![b' '; MAX_BYTES as usize]).unwrap();
        assert!(read(&big).is_ok());
        let binary = dir.path().join("binary.nagitheme");
        fs::write(&binary, [0xff, 0xfe, 0x00]).unwrap();
        assert!(read(&binary).is_err());
        assert!(read(dir.path()).is_err());
        assert!(read(&dir.path().join("missing")).is_err());
    }

    #[test]
    fn writes_nothing_but_themes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("x.nagitheme");
        for bad in ["", "calc.exe", "[1]", r#"{"theme":{}}"#, "<script>"] {
            assert!(write(&path, bad).is_err(), "{bad} was written");
        }
        let long = format!(
            r#"{{"nagiTheme":1,"theme":"{}"}}"#,
            "a".repeat(MAX_BYTES as usize)
        );
        assert!(write(&path, &long).is_err());
        assert!(!path.exists());
    }

    #[test]
    fn suggests_a_file_name_windows_accepts() {
        assert_eq!(file_name("Sea glass"), "Sea glass.nagitheme");
        assert_eq!(file_name("..\\..\\a:b*?<>|"), "ab.nagitheme");
        assert_eq!(file_name("CON"), "theme.nagitheme");
        assert_eq!(file_name("com3"), "theme.nagitheme");
        assert_eq!(file_name("///"), "theme.nagitheme");
        assert_eq!(file_name("抹茶"), "抹茶.nagitheme");
    }
}
