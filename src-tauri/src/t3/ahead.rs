//! Gets the database of Build ready before anybody waits for it. The first start after Nagi was
//! installed or updated has to make or change it, which is most of what that start takes. So it is
//! done once while the PC rests: by a command of the service that opens the database and ends. No
//! server runs for it, no agent is looked for and nothing leaves the PC.
use super::server::{self, Server};
use crate::job;
use std::{
    process::Child,
    sync::atomic::Ordering,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

/// Nagi's own start comes first.
const AFTER: Duration = Duration::from_secs(60);
/// How long nobody has touched the PC by then.
const RESTED: Duration = Duration::from_secs(30);
/// The part of all processors' time that others may use for the PC to count as resting.
const BUSY: f64 = 0.25;
const LONGEST: Duration = Duration::from_secs(300);

fn resting(untouched: Duration, busy: f64) -> bool {
    untouched >= RESTED && busy <= BUSY
}

/// Waits for a quiet moment and uses it. Ends without one when Build was started meanwhile.
pub fn begin(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        // Only the tests of a development build wait for less.
        let given = std::env::var("NAGI_BUILD_AHEAD")
            .ok()
            .filter(|_| cfg!(debug_assertions));
        let given = given.and_then(|seconds| seconds.parse().ok());
        std::thread::sleep(given.map_or(AFTER, Duration::from_secs));
        while server::wants_preparing(&app) {
            if given.is_some() || resting(untouched(), busy(Duration::from_secs(5))) {
                prepare(&app);
                return;
            }
            std::thread::sleep(Duration::from_secs(20));
        }
    });
}

fn prepare(app: &AppHandle) {
    let state = app.state::<Server>();
    // A start waits for this, so that two never change the database at once.
    let _one = state.database.lock().unwrap_or_else(|e| e.into_inner());
    if !server::wants_preparing(app) {
        return;
    }
    let Ok(mut child) = server::database_command(app) else {
        return;
    };
    let _tied = job::Tied::new(&child);
    slow_down(&child);
    let end = Instant::now() + LONGEST;
    let mut hurried = false;
    while Instant::now() < end && !state.ending.load(Ordering::Relaxed) {
        match child.try_wait() {
            Ok(None) => {}
            Ok(Some(status)) if status.success() => return server::prepared(app),
            _ => return,
        }
        // Somebody opened Build and waits.
        if !hurried && state.status().state != server::State::Off {
            hurried = true;
            speed_up(&child);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    // What was not finished is undone by the database itself, and done by the next start.
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(windows)]
fn set_priority(child: &Child, class: windows::Win32::System::Threading::PROCESS_CREATION_FLAGS) {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{Foundation::HANDLE, System::Threading::SetPriorityClass};
    let _ = unsafe { SetPriorityClass(HANDLE(child.as_raw_handle()), class) };
}
#[cfg(windows)]
fn slow_down(child: &Child) {
    set_priority(
        child,
        windows::Win32::System::Threading::IDLE_PRIORITY_CLASS,
    );
}
#[cfg(windows)]
fn speed_up(child: &Child) {
    set_priority(
        child,
        windows::Win32::System::Threading::NORMAL_PRIORITY_CLASS,
    );
}
#[cfg(not(windows))]
fn slow_down(_: &Child) {}
#[cfg(not(windows))]
fn speed_up(_: &Child) {}

/// Since when nobody has used the mouse or the keyboard.
#[cfg(windows)]
fn untouched() -> Duration {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    #[link(name = "kernel32")]
    extern "system" {
        fn GetTickCount() -> u32;
    }
    let mut last = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    if !unsafe { GetLastInputInfo(&raw mut last) }.as_bool() {
        return Duration::ZERO;
    }
    // Both count milliseconds and start again at 0 every 49 days.
    let now = unsafe { GetTickCount() };
    Duration::from_millis(now.wrapping_sub(last.dwTime).into())
}
#[cfg(not(windows))]
fn untouched() -> Duration {
    RESTED
}

/// The part of all processors' time that was used over a while.
#[cfg(windows)]
fn busy(over: Duration) -> f64 {
    use windows::Win32::{Foundation::FILETIME, System::Threading::GetSystemTimes};
    let read = || {
        let [mut idle, mut kernel, mut user] = [FILETIME::default(); 3];
        let all = [&raw mut idle, &raw mut kernel, &raw mut user].map(Some);
        unsafe { GetSystemTimes(all[0], all[1], all[2]) }.ok()?;
        let count = |t: FILETIME| u64::from(t.dwHighDateTime) << 32 | u64::from(t.dwLowDateTime);
        // The time in the kernel has the idle time in it.
        Some((count(idle), count(kernel) + count(user)))
    };
    let before = read();
    std::thread::sleep(over);
    match (before, read()) {
        (Some((idle, all)), Some((idle_then, all_then))) if all_then > all => {
            1.0 - (idle_then - idle) as f64 / (all_then - all) as f64
        }
        _ => 1.0,
    }
}
#[cfg(not(windows))]
fn busy(_: Duration) -> f64 {
    1.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_pc_that_nobody_uses_is_resting() {
        let [short, long] = [5, 45].map(Duration::from_secs);
        assert!(resting(long, 0.05));
        assert!(!resting(short, 0.05), "somebody works on it");
        assert!(!resting(long, 0.6), "it works on something of its own");
    }

    #[cfg(windows)]
    #[test]
    fn the_time_in_use_is_a_part_of_the_whole() {
        let used = busy(Duration::from_millis(200));
        assert!((0.0..=1.0).contains(&used), "{used}");
        assert!(untouched() < Duration::from_secs(60 * 60 * 24 * 50));
    }
}
