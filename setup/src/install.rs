//! Puts Nagi in its place: runs the plain installer that travels in this file, without a window
//! of its own, and watches how far it is.

use std::{
    ffi::OsString,
    fs::{self, File},
    io::Write,
    os::windows::{ffi::OsStringExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, Command},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant, SystemTime},
};
use windows::{
    Win32::{
        Foundation::{CloseHandle, HWND, LPARAM, WPARAM},
        Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute},
        System::{
            ProcessStatus::EnumProcesses,
            Registry::*,
            Threading::{
                OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
                QueryFullProcessImageNameW,
            },
        },
        UI::{
            Shell::IsUserAnAdmin,
            WindowsAndMessaging::{
                AllowSetForegroundWindow, EnumWindows, GWL_EXSTYLE, GetWindowLongW,
                GetWindowThreadProcessId, IsWindowVisible, PostMessageW, WM_CLOSE, WS_EX_APPWINDOW,
            },
        },
    },
    core::{BOOL, HSTRING, PWSTR},
};

/// The plain installer, whole. Empty in a build that was made without one.
static INSIDE: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/inside.exe"));
const NAME: &str = env!("NAGI_NAME");
/// Single visible product name for the installer UI (defaults to "Nagi").
pub const DISPLAY_NAME: &str = env!("NAGI_DISPLAY_NAME");
pub const VERSION: &str = env!("NAGI_VERSION");
const NO_WINDOW: u32 = 0x0800_0000;

/// The file that takes the longest to put in place, which is what shows how far it is. For the
/// edition with its own Chromium that is not the program.
const LARGEST: &str = env!("NAGI_LARGEST");

fn number(text: &str) -> u64 {
    text.parse().unwrap_or_default()
}

/// What it takes on the disk, for people.
pub fn megabytes() -> u64 {
    number(env!("NAGI_SIZE")).div_ceil(1_000_000)
}

fn setting(root: HKEY, path: &str, name: &str) -> Option<String> {
    let (path, name) = (HSTRING::from(path), HSTRING::from(name));
    let mut size = 0;
    unsafe {
        RegGetValueW(
            root,
            &path,
            &name,
            RRF_RT_REG_SZ,
            None,
            None,
            Some(&mut size),
        )
        .ok()
        .ok()?;
        let mut text = vec![0_u16; size as usize / 2];
        let into = text.as_mut_ptr() as _;
        RegGetValueW(
            root,
            &path,
            &name,
            RRF_RT_REG_SZ,
            None,
            Some(into),
            Some(&mut size),
        )
        .ok()
        .ok()?;
        text.truncate(size as usize / 2);
        Some(
            String::from_utf16_lossy(&text)
                .trim_end_matches('\0')
                .into(),
        )
    }
}

/// Whether windows are dark on this computer.
pub fn dark_windows() -> bool {
    let path = HSTRING::from(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
    let (mut light, mut size) = (1_u32, 4);
    let read = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            &path,
            &HSTRING::from("AppsUseLightTheme"),
            RRF_RT_REG_DWORD,
            None,
            Some(&raw mut light as _),
            Some(&mut size),
        )
    };
    read.is_ok() && light == 0
}

/// Nagi's windows are drawn by WebView2, which every Windows 11 has and an old Windows 10 may not.
fn has_webview() -> bool {
    const ID: &str = r"Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    [
        (HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node"),
        (HKEY_LOCAL_MACHINE, "SOFTWARE"),
        (HKEY_CURRENT_USER, "Software"),
    ]
    .iter()
    .filter_map(|(root, path)| setting(*root, &format!(r"{path}\{ID}"), "pv"))
    .any(|version| !version.is_empty() && version != "0.0.0.0")
}

/// The Nagi that is on this computer already.
pub struct Here {
    pub version: String,
    pub program: PathBuf,
}

pub fn here() -> Option<Here> {
    let path = format!(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\{NAME}");
    let get = |name| setting(HKEY_CURRENT_USER, &path, name);
    let program = Path::new(get("InstallLocation")?.trim_matches('"')).join(format!("{NAME}.exe"));
    program.is_file().then_some(Here {
        version: get("DisplayVersion")?,
        program,
    })
}

fn program_of(process: u32) -> Option<PathBuf> {
    unsafe {
        let open = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process).ok()?;
        let mut path = [0; 1024];
        let mut size = path.len() as u32;
        let into = PWSTR(path.as_mut_ptr());
        let read = QueryFullProcessImageNameW(open, PROCESS_NAME_WIN32, into, &mut size);
        let _ = CloseHandle(open);
        read.ok()?;
        Some(OsString::from_wide(&path[..size as usize]).into())
    }
}

fn same(a: &Path, b: &Path) -> bool {
    a.as_os_str().eq_ignore_ascii_case(b.as_os_str())
}

/// The open windows of this program that a person would call one. It has small ones of its own
/// for its messages, which count as visible from the start.
pub fn windows_of(program: &Path) -> Vec<HWND> {
    struct Search<'a>(&'a Path, Vec<HWND>);
    unsafe extern "system" fn look(window: HWND, search: LPARAM) -> BOOL {
        let search = unsafe { &mut *(search.0 as *mut Search) };
        let mut process = 0;
        unsafe { GetWindowThreadProcessId(window, Some(&mut process)) };
        let kind = unsafe { GetWindowLongW(window, GWL_EXSTYLE) } as u32;
        if unsafe { IsWindowVisible(window) }.as_bool()
            && kind & WS_EX_APPWINDOW.0 != 0
            && program_of(process).is_some_and(|path| same(&path, search.0))
        {
            search.1.push(window);
        }
        true.into()
    }
    let mut search = Search(program, Vec::new());
    let _ = unsafe { EnumWindows(Some(look), LPARAM(&raw mut search as _)) };
    search.1
}

/// Whether the program has a window that is really on the screen. Nagi keeps its own back until
/// its first picture is drawn, which only the desktop itself knows of.
pub fn on_screen(program: &Path) -> bool {
    windows_of(program).into_iter().any(|window| {
        let mut back = 0_u32;
        let size = size_of_val(&back) as u32;
        let _ = unsafe { DwmGetWindowAttribute(window, DWMWA_CLOAKED, &raw mut back as _, size) };
        back == 0
    })
}

pub fn runs(program: &Path) -> bool {
    let mut all = vec![0_u32; 8192];
    let mut size = 0;
    let room = (all.len() * 4) as u32;
    if unsafe { EnumProcesses(all.as_mut_ptr(), room, &mut size) }.is_err() {
        return false;
    }
    all.truncate(size as usize / 4);
    all.into_iter()
        .filter_map(program_of)
        .any(|path| same(&path, program))
}

/// Asks an open Nagi to close, so that it can put away what it has. The plain installer ends
/// it after this if it stays.
fn close(program: &Path) {
    for window in windows_of(program) {
        let _ = unsafe { PostMessageW(Some(window), WM_CLOSE, WPARAM(0), LPARAM(0)) };
    }
    let until = Instant::now() + Duration::from_secs(6);
    while runs(program) && Instant::now() < until {
        thread::sleep(Duration::from_millis(100));
    }
}

/// How the folder of the plain installer begins.
const FOLDER: &str = "nagi-setup-";

/// Takes away what an installer left that was ended from outside, after some hours.
fn sweep(all: &Path) {
    let long = Duration::from_secs(6 * 3600);
    for old in fs::read_dir(all).into_iter().flatten().flatten() {
        let ours = old.file_name().to_string_lossy().starts_with(FOLDER);
        let made = old.metadata().and_then(|m| m.modified());
        if ours && made.is_ok_and(|at| at.elapsed().is_ok_and(|age| age > long)) {
            let _ = fs::remove_file(old.path().join("setup.exe"));
            let _ = fs::remove_dir(old.path());
        }
    }
}

/// The plain installer as a file, in a folder nobody else knows of. Gone when this is.
struct Unpacked(PathBuf);
impl Unpacked {
    fn new() -> std::io::Result<Self> {
        sweep(&std::env::temp_dir());
        let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH);
        let name = format!(
            "{FOLDER}{}-{:x}",
            std::process::id(),
            now.unwrap_or_default().as_nanos()
        );
        let folder = std::env::temp_dir().join(name);
        fs::create_dir(&folder)?;
        let made = Self(folder);
        let mut file = File::create_new(made.program())?;
        file.write_all(INSIDE)?;
        Ok(made)
    }
    fn program(&self) -> PathBuf {
        self.0.join("setup.exe")
    }
    fn start(&self, arguments: &str) -> std::io::Result<Child> {
        Command::new(self.program())
            .raw_arg(arguments)
            .creation_flags(NO_WINDOW)
            .spawn()
    }
}
impl Drop for Unpacked {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Does what the plain installer does when it is given these arguments, with nothing added.
pub fn plainly(arguments: &str) -> i32 {
    let run = || Unpacked::new()?.start(arguments)?.wait();
    match run() {
        Ok(done) if !INSIDE.is_empty() => done.code().unwrap_or(1),
        _ => 1,
    }
}

#[derive(Clone, Default)]
pub struct State {
    /// From 0 to 1.
    pub done: f32,
    /// Something of Microsoft's comes first, and nobody can say how long that takes.
    pub fetching: bool,
    pub end: Option<Result<PathBuf, String>>,
}

fn install(state: &Mutex<State>) -> Result<PathBuf, String> {
    if INSIDE.is_empty() {
        return Err(format!(
            "This copy of the installer has no {DISPLAY_NAME} in it. Get the one on the website."
        ));
    }
    state.lock().unwrap().fetching = LARGEST != "libcef.dll" && !has_webview();
    if let Some(old) = here()
        && runs(&old.program)
    {
        close(&old.program);
    }
    let unpacked = Unpacked::new()
        .map_err(|e| format!("There is no room for {DISPLAY_NAME}'s files. Windows says: {e}"))?;
    state.lock().unwrap().done = 0.12;
    let begun = SystemTime::now();
    let mut running = unpacked
        .start("/S")
        .map_err(|e| format!("Windows did not let the installer start. It says: {e}"))?;
    let local = std::env::var_os("LOCALAPPDATA").unwrap_or_default();
    let usual = Path::new(&local).join(NAME).join(format!("{NAME}.exe"));
    let target_exe = here().map_or(usual, |h| h.program);
    let place = target_exe.with_file_name(LARGEST);
    // Chromium stages extraction into `<install_dir>.new` before swapping atomically.
    let staged = target_exe.parent().and_then(|dir| {
        let base = dir.file_name()?.to_string_lossy();
        Some(dir.with_file_name(format!("{base}.new")).join(LARGEST))
    });
    let whole = number(env!("NAGI_LARGEST_SIZE")).max(1);
    let ended = loop {
        if let Some(ended) = running.try_wait().map_err(|e| e.to_string())? {
            break ended;
        }
        // An older one has its size already. Only what was written since counts.
        let fresh = |path: &Path| {
            fs::metadata(path)
                .ok()
                .filter(|file| file.modified().is_ok_and(|at| at >= begun))
        };
        if let Some(file) = staged.as_deref().and_then(fresh).or_else(|| fresh(&place)) {
            let part = file.len() as f32 / whole as f32;
            let mut state = state.lock().unwrap();
            state.done = state.done.max(0.12 + 0.8 * part.min(1.0));
            state.fetching = false;
        }
        thread::sleep(Duration::from_millis(30));
    };
    match here() {
        Some(new) if ended.success() && new.version == VERSION => Ok(new.program),
        _ => Err(format!(
            "The files could not be put in place (number {}). Close {DISPLAY_NAME} if it is open, then try again.",
            ended.code().unwrap_or(-1)
        )),
    }
}

/// Starts it, beside the painting.
pub fn begin() -> Arc<Mutex<State>> {
    let state = Arc::new(Mutex::new(State::default()));
    let told = state.clone();
    thread::spawn(move || {
        let end = install(&told);
        let mut state = told.lock().unwrap();
        state.fetching = false;
        if end.is_ok() {
            state.done = 1.0;
        }
        state.end = Some(end);
    });
    state
}

/// Opens Nagi, as the person and not as an administrator.
pub fn open(program: &Path) {
    if unsafe { IsUserAnAdmin() }.as_bool() {
        let _ = Command::new("explorer.exe").arg(program).spawn();
    } else if let Ok(child) = Command::new(program).spawn() {
        let _ = unsafe { AllowSetForegroundWindow(child.id()) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_old_remains_of_its_own_are_swept_away() {
        let all = std::env::temp_dir().join(format!("nagi-sweep-{}", std::process::id()));
        let old = SystemTime::now() - Duration::from_secs(24 * 3600);
        for (name, file) in [
            ("nagi-setup-1", "setup.exe"),
            ("nagi-setup-2", "setup.exe"),
            ("nagi-setup-3", "mine.txt"),
            ("other", "setup.exe"),
        ] {
            let folder = all.join(name);
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join(file), "").unwrap();
            if name != "nagi-setup-2" {
                let options = std::os::windows::fs::OpenOptionsExt::custom_flags(
                    fs::OpenOptions::new().write(true),
                    0x0200_0000, // so that a folder can be opened
                )
                .open(&folder);
                options.unwrap().set_modified(old).unwrap();
            }
        }
        sweep(&all);
        let left = |name: &str| all.join(name).exists();
        assert!(!left("nagi-setup-1") && left("nagi-setup-2") && left("other"));
        assert!(
            all.join("nagi-setup-3/mine.txt").exists(),
            "what it did not put there stays"
        );
        fs::remove_dir_all(&all).unwrap();
    }
}
