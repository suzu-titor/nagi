use crate::error::{AppError, Result};
use std::path::Path;
use windows::Win32::UI::{
    Shell::{ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems, ShellExecuteW},
    WindowsAndMessaging::SW_SHOWNORMAL,
};
use windows_core::{w, HSTRING};

pub fn open_file(path: &Path) -> Result<()> {
    let path_w = HSTRING::from(path.as_os_str());
    let rc = unsafe { ShellExecuteW(None, w!("open"), &path_w, None, None, SW_SHOWNORMAL) };
    if (rc.0 as isize) <= 32 {
        return Err(AppError::Io(std::io::Error::last_os_error()));
    }
    Ok(())
}

pub fn show_in_folder(path: &Path) -> Result<()> {
    if path.exists() {
        let path_w = HSTRING::from(path.as_os_str());
        unsafe {
            let pidl = ILCreateFromPathW(&path_w);
            if !pidl.is_null() {
                let res = SHOpenFolderAndSelectItems(pidl, None, 0);
                ILFree(Some(pidl.cast_const()));
                if res.is_ok() {
                    return Ok(());
                }
            }
        }
    }
    let parent = path
        .parent()
        .filter(|p| p.is_dir())
        .ok_or_else(|| AppError::NotFound("That file and its folder no longer exist.".into()))?;
    open_file(parent)
}
