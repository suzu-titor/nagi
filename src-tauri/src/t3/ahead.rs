//! Gets Build ready before anybody waits for it. The first start after Nagi was installed or updated
//! has Windows check every file of it, and may have to change its database, which is most of what
//! that start takes. So it is done once while the PC has little to do: by a command of the service
//! that opens the database and ends. No server runs for it, no agent is looked for and nothing
//! leaves the PC.
//!
//! For people who work with Build the server itself is started then, so that Build opens at once.
use super::server::{self, Server};
use crate::job;
use std::{
    process::Child,
    sync::atomic::Ordering,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

/// Nagi's own start comes first.
const AFTER: Duration = Duration::from_secs(15);
/// The part of all processors' time that others may use for the PC to have little to do. Somebody may
/// well be at it: what runs here gives way to everything else.
const BUSY: f64 = 0.25;
/// Memory that has to be free before the server is started for somebody who has not asked yet.
const ROOM: u64 = 3 << 30;
const LONGEST: Duration = Duration::from_secs(300);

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
        let quiet = || given.is_some() || busy(Duration::from_secs(3)) <= BUSY;
        while server::wants_preparing(&app) {
            if quiet() {
                prepare(&app);
                break;
            }
            std::thread::sleep(Duration::from_secs(10));
        }
        while server::could_start(&app) && server::is_in_use(&app) && free_memory() >= ROOM {
            if quiet() {
                server::ensure(&app);
                return;
            }
            std::thread::sleep(Duration::from_secs(10));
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

#[cfg(windows)]
fn free_memory() -> u64 {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut now = MEMORYSTATUSEX {
        dwLength: size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    match unsafe { GlobalMemoryStatusEx(&raw mut now) } {
        Ok(()) => now.ullAvailPhys,
        Err(_) => 0,
    }
}
#[cfg(not(windows))]
fn free_memory() -> u64 {
    0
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

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn the_time_in_use_is_a_part_of_the_whole() {
        let used = busy(Duration::from_millis(200));
        assert!((0.0..=1.0).contains(&used), "{used}");
    }

    #[cfg(windows)]
    #[test]
    fn the_free_memory_is_known() {
        assert!(free_memory() > 1 << 20);
    }
}
