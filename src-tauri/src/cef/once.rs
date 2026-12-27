//! A second start tells the Nagi that is open and ends. The plugin for this only comes to it
//! once Chromium runs, and a second Chromium cannot open the same folder.
use super::IDENTIFIER;
use std::sync::atomic::{AtomicBool, Ordering};
use windows::Win32::{
    Foundation::{CloseHandle, HWND, LPARAM, WPARAM},
    System::{
        DataExchange::COPYDATASTRUCT,
        Threading::{
            GetCurrentProcess, OpenMutexW, OpenProcess, TerminateProcess, WaitForSingleObject,
            PROCESS_SYNCHRONIZE, SYNCHRONIZATION_SYNCHRONIZE,
        },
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
static AGAIN: AtomicBool = AtomicBool::new(false);
const BEFORE: &str = "NAGI_COMES_AFTER";
/// Longer than Chromium ever takes to end.
const END_MS: u32 = 30_000;

/// Another Nagi is started when this one is through with Chromium.
pub(crate) fn follow_me() {
    AGAIN.store(true, Ordering::Relaxed);
}

/// For whoever leaves without coming back here, as the updater does once its installer runs.
pub(super) fn end_at_once_on_exit() {
    extern "C" fn stop() {
        unsafe {
            let _ = TerminateProcess(GetCurrentProcess(), 0);
        }
    }
    extern "C" {
        fn atexit(call: extern "C" fn()) -> std::os::raw::c_int;
    }
    unsafe { atexit(stop) };
}

/// The end of this process, after Chromium's. As Chrome does it, nothing else is taken down: a
/// library that waits for a thread that is gone would keep it for ever.
pub(super) fn end() -> ! {
    if AGAIN.load(Ordering::Relaxed) {
        std::env::set_var(BEFORE, std::process::id().to_string());
        if let Ok(own) = std::env::current_exe() {
            let given = std::env::args_os().skip(1);
            let _ = std::process::Command::new(own).args(given).spawn();
        }
    }
    unsafe {
        let _ = TerminateProcess(GetCurrentProcess(), 0);
    }
    std::process::abort()
}

/// Waits for the Nagi that started this one, which keeps Chromium's folder until its very end.
pub(super) fn wait_for_the_last() {
    let last = std::env::var(BEFORE).ok().and_then(|id| id.parse().ok());
    std::env::remove_var(BEFORE);
    let Some(last) = last else { return };
    unsafe {
        if let Ok(process) = OpenProcess(PROCESS_SYNCHRONIZE, false, last) {
            WaitForSingleObject(process, END_MS);
            let _ = CloseHandle(process);
        }
    }
}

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
