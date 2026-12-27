//! A second start tells the Nagi that is open and ends. The plugin for this only comes to it
//! once Chromium runs, and a second Chromium cannot open the same folder.
use super::IDENTIFIER;
use windows::Win32::{
    Foundation::{CloseHandle, HWND, LPARAM, WPARAM},
    System::{
        DataExchange::COPYDATASTRUCT,
        Threading::{OpenMutexW, SYNCHRONIZATION_SYNCHRONIZE},
    },
    UI::WindowsAndMessaging::{
        AllowSetForegroundWindow, FindWindowW, GetWindowThreadProcessId, SendMessageTimeoutW,
        SMTO_NORMAL, WM_COPYDATA,
    },
};
use windows_core::HSTRING;

/// How the plugin marks the folder and the arguments of a start, with a NUL between them.
const ARGUMENTS: usize = 1543;
const WAIT_MS: u32 = 10_000;

fn window() -> Option<HWND> {
    let (class, name) = (
        HSTRING::from(format!("{IDENTIFIER}-sic")),
        HSTRING::from(format!("{IDENTIFIER}-siw")),
    );
    unsafe { FindWindowW(&class, &name) }.ok()
}

/// Hands this start over to the Nagi that is open. False when there is none.
pub(super) fn told_the_other() -> bool {
    let mutex = HSTRING::from(format!("{IDENTIFIER}-sim"));
    let Ok(open) = (unsafe { OpenMutexW(SYNCHRONIZATION_SYNCHRONIZE, false, &mutex) }) else {
        return false;
    };
    let _ = unsafe { CloseHandle(open) };
    let Some(window) = window() else {
        return false;
    };
    let folder = std::env::current_dir().unwrap_or_default();
    let mut said = folder.to_string_lossy().into_owned();
    for argument in std::env::args_os() {
        said.push('\0');
        said.push_str(&argument.to_string_lossy());
    }
    let data = COPYDATASTRUCT {
        dwData: ARGUMENTS,
        cbData: said.len() as u32,
        lpData: said.as_ptr() as *mut _,
    };
    unsafe {
        // Or Windows would not let it come to the front.
        let mut process = 0;
        GetWindowThreadProcessId(window, Some(&mut process));
        let _ = AllowSetForegroundWindow(process);
        SendMessageTimeoutW(
            window,
            WM_COPYDATA,
            WPARAM(0),
            LPARAM(&raw const data as isize),
            SMTO_NORMAL,
            WAIT_MS,
            None,
        );
    }
    true
}
