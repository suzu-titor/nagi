//! A second start tells the Nagi that is open and ends. The plugin for this only comes to it
//! once Chromium runs, and a second Chromium cannot open the same folder.
use super::IDENTIFIER;
use std::{
    fs::File,
    io,
    os::windows::fs::OpenOptionsExt,
    path::Path,
    sync::Mutex,
    time::{Duration, Instant},
};

use std::sync::atomic::{AtomicBool, Ordering};
use windows::Win32::{
    Foundation::{CloseHandle, HANDLE, HWND, LPARAM, WPARAM},
    System::{
        DataExchange::COPYDATASTRUCT,
        Threading::{
            GetCurrentProcess, GetThreadPriority, OpenMutexW, OpenProcess, SetThreadPriority,
            TerminateProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
            SYNCHRONIZATION_SYNCHRONIZE, THREAD_PRIORITY_NORMAL,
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
/// Only Chromium's end is left to do.
static LEAVING: AtomicBool = AtomicBool::new(false);
static AGAIN: AtomicBool = AtomicBool::new(false);
/// How long Chromium may take to put itself away. Mostly it needs one to four seconds, now and
/// then half a minute, in which nobody could open Nagi again.
const PUT_AWAY: Duration = Duration::from_secs(5);
const BEFORE: &str = "NAGI_COMES_AFTER";
/// Bound the wait even if the first process is hung.
const END_MS: u32 = 120_000;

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
    // The time limit can come just as Chromium is through. Whoever is second waits for the end.
    static ENDING: Mutex<()> = Mutex::new(());
    let _first = ENDING.lock();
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

/// Everything of Nagi's is done and only Chromium is left. What it keeps is safe from a sudden end,
/// as it is when the power fails, and its cookies were written down before.
pub(crate) fn no_longer_than_this() {
    LEAVING.store(true, Ordering::Relaxed);
    std::thread::spawn(|| {
        std::thread::sleep(PUT_AWAY);
        end()
    });
}

/// Chromium does its lesser work, such as looking through the shell extensions of other programs, on
/// threads whose reading and writing Windows puts behind everybody else's. While something keeps the
/// disk busy that is never their turn, and neither Chromium's end nor that of the process gets past a
/// read that has begun: Nagi was seen to stay for minutes. So they read as any other thread does.
/// The end also waits for what these threads have begun, so then they get their turn on a busy
/// processor too.
pub(super) fn let_nothing_starve() {
    const IO_PRIORITY: i32 = 22;
    const NORMAL: u32 = 2;
    const ACCESS: u32 = 0x0020 | 0x0040; // to set, and to ask
    #[link(name = "ntdll")]
    extern "system" {
        fn NtGetNextThread(
            process: HANDLE,
            after: HANDLE,
            access: u32,
            attributes: u32,
            flags: u32,
            next: *mut HANDLE,
        ) -> i32;
        fn NtQueryInformationThread(
            thread: HANDLE,
            what: i32,
            value: *mut u32,
            size: u32,
            needed: *mut u32,
        ) -> i32;
        fn NtSetInformationThread(thread: HANDLE, what: i32, value: *const u32, size: u32) -> i32;
    }
    std::thread::spawn(|| loop {
        let leaving = LEAVING.load(Ordering::Relaxed);
        let mut at = HANDLE::default();
        loop {
            let mut next = HANDLE::default();
            unsafe {
                let found = NtGetNextThread(GetCurrentProcess(), at, ACCESS, 0, 0, &mut next) >= 0;
                if !at.is_invalid() {
                    let _ = CloseHandle(at);
                }
                if !found {
                    break;
                }
                let mut now = NORMAL;
                let _ =
                    NtQueryInformationThread(next, IO_PRIORITY, &mut now, 4, std::ptr::null_mut());
                if now < NORMAL {
                    let _ = NtSetInformationThread(next, IO_PRIORITY, &NORMAL, 4);
                }
                if leaving && GetThreadPriority(next) < THREAD_PRIORITY_NORMAL.0 {
                    let _ = SetThreadPriority(next, THREAD_PRIORITY_NORMAL);
                }
            }
            at = next;
        }
        // Looked at in small steps, as the end is not to wait for this either.
        for _ in 0..10 {
            std::thread::sleep(Duration::from_millis(50));
            if LEAVING.load(Ordering::Relaxed) {
                break;
            }
        }
    });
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
fn told_the_other() -> bool {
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

/// Windows releases these handles even when the task is ended. Keep ownership through
/// CefShutdown, long after the single-instance plugin has destroyed its message window.
fn exclusive(root: &Path, name: &str) -> io::Result<File> {
    File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(0)
        .open(root.join(name))
}

pub(crate) fn closing() {
    static DRAINING: std::sync::OnceLock<File> = std::sync::OnceLock::new();
    if let Ok(file) = exclusive(&super::root(), "chromium.closing") {
        let _ = DRAINING.set(file);
    }
}

/// A launch during teardown must not send its links to a disappearing window.
pub(super) fn acquire(root: &Path) -> io::Result<Option<File>> {
    std::fs::create_dir_all(root)?;
    let start = Instant::now();
    loop {
        match exclusive(root, "chromium.lock") {
            Ok(file) => return Ok(Some(file)),
            Err(error)
                if error.raw_os_error() == Some(32)
                    && start.elapsed() < Duration::from_millis(END_MS.into()) => {}
            Err(error) => return Err(error),
        }
        if std::env::var_os("NAGI_DATA_DIR").is_none()
            && exclusive(root, "chromium.closing").is_ok()
            && told_the_other()
        {
            return Ok(None);
        }
        std::thread::sleep(Duration::from_millis(80));
    }
}
