//! Ties child processes to Nagi's own lifetime. Windows ends everything in the
//! job when its last handle closes, which happens even if Nagi is killed.
use std::process::Child;

/// Best effort: an unusual host may already forbid nested jobs, and the normal
/// clean-up on exit still applies there.
#[cfg(windows)]
pub fn tie(child: &Child) {
    use std::{os::windows::io::AsRawHandle, sync::LazyLock};
    use windows::Win32::{Foundation::HANDLE, System::JobObjects::*};

    // Held as a number because HANDLE is not Sync. Never closed on purpose.
    static JOB: LazyLock<Option<isize>> = LazyLock::new(|| unsafe {
        let job = CreateJobObjectW(None, None).ok()?;
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        )
        .ok()?;
        Some(job.0 as isize)
    });
    if let Some(job) = *JOB {
        let _ = unsafe {
            AssignProcessToJobObject(HANDLE(job as *mut _), HANDLE(child.as_raw_handle()))
        };
    }
}

/// Ends a child that asks for more memory than this. The limit stays with the
/// child after the handle is closed.
#[cfg(windows)]
pub fn limit_memory(child: &Child, bytes: usize) {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::{CloseHandle, HANDLE},
        System::JobObjects::*,
    };
    unsafe {
        let Ok(job) = CreateJobObjectW(None, None) else {
            return;
        };
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_PROCESS_MEMORY;
        limits.ProcessMemoryLimit = bytes;
        let set = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        );
        if set.is_ok() {
            let _ = AssignProcessToJobObject(job, HANDLE(child.as_raw_handle()));
        }
        let _ = CloseHandle(job);
    }
}

/// A child and all it starts, ended together when this is dropped or Nagi ends.
pub struct Tied(#[cfg(windows)] Option<isize>);

#[cfg(windows)]
impl Tied {
    pub fn new(child: &Child) -> Self {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::{Foundation::HANDLE, System::JobObjects::*};
        // First Nagi's own job, then one inside it. Its last handle is the one held here.
        tie(child);
        Self(unsafe {
            CreateJobObjectW(None, None).ok().map(|job| {
                let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let _ = SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    (&raw const limits).cast(),
                    size_of_val(&limits) as u32,
                );
                let _ = AssignProcessToJobObject(job, HANDLE(child.as_raw_handle()));
                job.0 as isize
            })
        })
    }
}

#[cfg(windows)]
impl Drop for Tied {
    fn drop(&mut self) {
        use windows::Win32::Foundation::{CloseHandle, HANDLE};
        if let Some(job) = self.0.take() {
            let _ = unsafe { CloseHandle(HANDLE(job as *mut _)) };
        }
    }
}

/// Ends a process Nagi has started, by its number, while whoever holds it waits for it.
#[cfg(windows)]
pub fn end_process(id: u32) {
    use windows::Win32::{
        Foundation::CloseHandle,
        System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE},
    };
    unsafe {
        if let Ok(process) = OpenProcess(PROCESS_TERMINATE, false, id) {
            let _ = TerminateProcess(process, 1);
            let _ = CloseHandle(process);
        }
    }
}

#[cfg(not(windows))]
impl Tied {
    pub fn new(child: &Child) -> Self {
        tie(child);
        Self()
    }
}

#[cfg(not(windows))]
pub fn tie(_: &Child) {}
#[cfg(not(windows))]
pub fn limit_memory(_: &Child, _: usize) {}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};
    use windows::Win32::{Foundation::HANDLE, System::JobObjects::IsProcessInJob};

    #[test]
    fn a_tied_child_is_in_the_job() {
        use std::os::windows::io::AsRawHandle;
        let mut child = Command::new("cmd.exe")
            .args(["/D", "/C", "pause"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        tie(&child);
        let mut inside = Default::default();
        unsafe { IsProcessInJob(HANDLE(child.as_raw_handle()), None, &mut inside) }.unwrap();
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(inside.as_bool());
    }

    /// A child that asks for more memory than the limit should be ended.
    #[test]
    fn a_memory_limit_ends_a_child_that_asks_for_too_much() {
        use std::io::Read;
        // Ask for ~80 MB in one go. The limit is 32 MB.
        let mut child = Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                "$b = New-Object byte[] (80MB); $b[0] = 1; Start-Sleep -Seconds 8; exit 0",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        tie(&child);
        limit_memory(&child, 32 * 1024 * 1024);
        let status = child.wait().unwrap();
        let mut err = String::new();
        if let Some(mut pipe) = child.stderr.take() {
            let _ = pipe.read_to_string(&mut err);
        }
        assert!(
            !status.success(),
            "the child kept running past the memory limit (status {status}, stderr {err})"
        );
    }
}
