//! Runs one agent process from start to end. Its output is untrusted and may be
//! endless, garbage or silent, and it may leave programs of its own behind.
use crate::{error::Result, files::plain, terminal::kill_tree};
use std::{
    collections::VecDeque,
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError},
        Arc,
    },
    time::Duration,
};

const MAX_LINE: usize = 8 * 1024 * 1024;
const MAX_ERROR_LINE: usize = 4 * 1024;
const ERROR_LINES: usize = 8;
/// How long a process may stay after it has said that it is done.
const LAST_WORDS: Duration = Duration::from_millis(if cfg!(test) { 500 } else { 10_000 });
/// How long output may still arrive once the process itself is gone.
const LEFTOVERS: Duration = Duration::from_secs(2);

/// A process and everything it starts, so that all of it can be stopped.
pub struct Tree {
    pid: u32,
    gone: AtomicBool,
    #[cfg(windows)]
    job: Option<job::Job>,
}

impl Tree {
    pub fn new(child: &Child) -> Arc<Self> {
        crate::job::tie(child);
        Arc::new(Self {
            pid: child.id(),
            gone: AtomicBool::new(false),
            #[cfg(windows)]
            job: job::Job::around(child),
        })
    }

    /// Blocks until the process itself is gone, and says whether it went well.
    pub fn wait(&self, mut child: Child) -> bool {
        let ended = child.wait();
        // Windows may give the id to another program once `child` is dropped.
        self.gone.store(true, Ordering::Release);
        ended.is_ok_and(|s| s.success())
    }

    pub fn ended(&self) -> bool {
        self.gone.load(Ordering::Acquire)
    }

    /// Whether a process is one of those it started.
    pub fn holds(&self, pid: u32) -> bool {
        #[cfg(windows)]
        if let Some(job) = &self.job {
            return job.holds(pid);
        }
        pid == self.pid && !self.ended()
    }

    pub fn kill(&self) {
        // Ends everything at once, also what outlived the process itself.
        #[cfg(windows)]
        if let Some(job) = &self.job {
            return job.end();
        }
        // The id is only used while it cannot belong to another program.
        if !self.gone.load(Ordering::Acquire) {
            kill_tree(self.pid);
        }
    }
}

#[cfg(windows)]
mod job {
    use std::{os::windows::io::AsRawHandle, process::Child};
    use windows::Win32::{
        Foundation::{CloseHandle, HANDLE},
        System::{
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, IsProcessInJob, TerminateJobObject,
            },
            Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
        },
    };

    /// Kept as a number because HANDLE is neither Send nor Sync.
    pub struct Job(isize);

    impl Job {
        pub fn around(child: &Child) -> Option<Self> {
            unsafe {
                let job = Self(CreateJobObjectW(None, None).ok()?.0 as isize);
                AssignProcessToJobObject(job.handle(), HANDLE(child.as_raw_handle())).ok()?;
                Some(job)
            }
        }
        fn handle(&self) -> HANDLE {
            HANDLE(self.0 as *mut _)
        }
        pub fn holds(&self, pid: u32) -> bool {
            let mut inside = windows_core::BOOL::default();
            unsafe {
                let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                    return false;
                };
                let asked = IsProcessInJob(process, Some(self.handle()), &mut inside);
                let _ = CloseHandle(process);
                asked.is_ok() && inside.as_bool()
            }
        }
        pub fn end(&self) {
            let _ = unsafe { TerminateJobObject(self.handle(), 1) };
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            let _ = unsafe { CloseHandle(self.handle()) };
        }
    }
}

/// What to do after a line of output.
pub enum Next {
    More,
    /// The agent says it is done. It gets a moment to leave by itself.
    Last,
    Kill,
}

pub struct Ran {
    pub success: bool,
    /// The last lines it wrote to its error output.
    pub said: String,
}

enum Heard {
    Line(Vec<u8>),
    Gone(bool),
}

/// Reads one line, keeping at most `limit` bytes of it. False at the end.
fn next_line(from: &mut impl BufRead, limit: usize, line: &mut Vec<u8>) -> std::io::Result<bool> {
    line.clear();
    let mut any = false;
    loop {
        let buffer = match from.fill_buf() {
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            other => other?,
        };
        if buffer.is_empty() {
            return Ok(any);
        }
        any = true;
        let end = buffer.iter().position(|b| *b == b'\n');
        let piece = &buffer[..end.unwrap_or(buffer.len())];
        let room = limit.saturating_sub(line.len());
        line.extend_from_slice(&piece[..piece.len().min(room)]);
        let used = end.map_or(buffer.len(), |i| i + 1);
        from.consume(used);
        if end.is_some() {
            return Ok(true);
        }
    }
}

fn last_lines(from: impl Read) -> String {
    let mut reader = BufReader::new(from);
    let (mut line, mut tail) = (Vec::new(), VecDeque::new());
    while matches!(next_line(&mut reader, MAX_ERROR_LINE, &mut line), Ok(true)) {
        if tail.len() == ERROR_LINES {
            tail.pop_front();
        }
        tail.push_back(String::from_utf8_lossy(&line).trim_end().to_string());
    }
    tail.make_contiguous().join("\n")
}

/// Input that is known from the start.
pub fn all_at_once(text: String) -> Receiver<String> {
    let (say, input) = mpsc::channel();
    let _ = say.send(text);
    input
}

/// Starts `command` in `folder`, passes on `input` until nobody can add to it, and hands each line of output
/// to `on_line`. `started` is called with the process and says whether to go on.
/// When this returns, the process and all it started are gone. Fails only if it
/// could not start.
pub fn run(
    mut command: Command,
    folder: &Path,
    input: Receiver<String>,
    started: impl FnOnce(Arc<Tree>) -> bool,
    mut on_line: impl FnMut(&str) -> Next,
) -> Result<Ran> {
    let mut child = command
        .current_dir(plain(folder))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let tree = Tree::new(&child);
    let mut stdin = child.stdin.take().expect("stdin is piped");
    let stdout = child.stdout.take().expect("stdout is piped");
    let stderr = child.stderr.take().expect("stderr is piped");
    // Few lines wait at a time, so a flood of output slows the agent, not Nagi.
    let (tell, heard) = mpsc::sync_channel(4);
    let (tell_errors, errors) = mpsc::channel();

    std::thread::spawn(move || {
        for text in input {
            if stdin.write_all(text.as_bytes()).is_err() || stdin.flush().is_err() {
                break;
            }
        }
    });
    std::thread::spawn(move || tell_errors.send(last_lines(stderr)));
    let lines = tell.clone();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut line = Vec::new();
        while matches!(next_line(&mut reader, MAX_LINE, &mut line), Ok(true)) {
            if lines.send(Heard::Line(std::mem::take(&mut line))).is_err() {
                let _ = std::io::copy(&mut reader, &mut std::io::sink());
                return;
            }
        }
    });
    let waited = tree.clone();
    std::thread::spawn(move || {
        let _ = tell.send(Heard::Gone(waited.wait(child)));
    });

    let mut limit = (!started(tree.clone())).then_some(Duration::ZERO);
    let mut success = false;
    loop {
        let next = match limit {
            Some(limit) => heard.recv_timeout(limit),
            None => heard.recv().map_err(|_| RecvTimeoutError::Disconnected),
        };
        match next {
            Ok(Heard::Line(line)) => match on_line(&String::from_utf8_lossy(&line)) {
                Next::More => {}
                Next::Last => limit = limit.or(Some(LAST_WORDS)),
                Next::Kill => break,
            },
            Ok(Heard::Gone(ok)) => {
                success = ok;
                limit = Some(LEFTOVERS);
            }
            Err(_) => break,
        }
    }
    drop(heard);
    tree.kill();
    Ok(Ran {
        success,
        said: errors.recv_timeout(LEFTOVERS).unwrap_or_default(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_without_end_is_cut_and_the_next_one_is_read_whole() {
        let text = [vec![b'x'; 5000], b"\nnext\nlast".to_vec()].concat();
        let mut reader = BufReader::with_capacity(64, std::io::Cursor::new(text));
        let mut line = Vec::new();
        assert!(next_line(&mut reader, 100, &mut line).unwrap());
        assert_eq!(line.len(), 100);
        assert!(next_line(&mut reader, 100, &mut line).unwrap());
        assert_eq!(line, b"next");
        assert!(next_line(&mut reader, 100, &mut line).unwrap());
        assert_eq!(line, b"last");
        assert!(!next_line(&mut reader, 100, &mut line).unwrap());
    }
}
