//! Live preview. Static projects are served by a small read-only loopback
//! server. Others run the person's own dev command after they trust the
//! project. Previewed pages open as ordinary, unprivileged web pages.
use crate::{
    agent::{process::Tree, review, Agents},
    error::{AppError, Result},
    files::{plain, project_root, require_trusted, resolve},
    store::Store,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex, MutexGuard,
    },
    time::{Duration, Instant, SystemTime},
};
use tauri::{AppHandle, Manager, State};

const START_LIMIT: Duration = Duration::from_secs(45);
const MAX_OUTPUT_LINE: usize = 16 * 1024;
const MOST_GIVEN: usize = 500;

/// The files a server gave out, as old as they were then.
type Given = Arc<Mutex<HashMap<PathBuf, Option<SystemTime>>>>;

fn age(file: &Path) -> Option<SystemTime> {
    fs::metadata(file).and_then(|m| m.modified()).ok()
}

enum Running {
    Static {
        stop: Arc<AtomicBool>,
        port: u16,
        given: Given,
    },
    Command(Arc<Tree>),
}

struct Preview {
    running: Running,
    /// Set when it shows a run's proposed files instead of the project's.
    run_id: Option<String>,
}

/// Between a project and a folder of its, in the name of a server for that folder alone.
const FOLDER: char = '\n';

/// At most one preview for each project, and one server for each folder that Build made pages in.
#[derive(Clone, Default)]
pub struct Previews(Arc<Mutex<HashMap<String, Preview>>>, Arc<Mutex<Book>>);

/// A folder that Build made pages in, and the port it is served on. The same after a restart, or
/// a tab with its page would lead nowhere and forget what the person ticked there.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Kept {
    workspace: String,
    root: PathBuf,
    port: u16,
    /// Ports it had before and could not have again. Tabs may still name them.
    #[serde(default)]
    before: Vec<u16>,
}

/// The folders served before, the latest last.
#[derive(Default)]
struct Book {
    file: Option<PathBuf>,
    kept: Vec<Kept>,
}

const MOST_KEPT: usize = 200;
const MOST_BEFORE: usize = 8;

impl Book {
    fn port(&self, workspace: &str, root: &Path) -> Option<u16> {
        let mut all = self.kept.iter();
        all.find(|k| k.workspace == workspace && k.root == root)
            .map(|k| k.port)
    }

    fn keep(&mut self, workspace: &str, root: &Path, port: u16) {
        let same = |k: &Kept| k.workspace == workspace && k.root == root;
        if self.kept.last().is_some_and(|k| same(k) && k.port == port) {
            return;
        }
        let mut before = Vec::new();
        self.kept.retain_mut(|k| {
            if same(k) {
                before.append(&mut k.before);
                before.push(k.port);
                return false;
            }
            k.before.retain(|p| *p != port);
            k.port != port
        });
        before.retain(|p| *p != port);
        before.drain(..before.len().saturating_sub(MOST_BEFORE));
        self.kept.push(Kept {
            workspace: workspace.into(),
            root: root.into(),
            port,
            before,
        });
        let over = self.kept.len().saturating_sub(MOST_KEPT);
        self.kept.drain(..over);
        // Without it a page only gets another address the next time.
        if let (Some(file), Ok(text)) = (&self.file, serde_json::to_vec(&self.kept)) {
            let _ = fs::write(file, text);
        }
    }
}

impl Previews {
    /// As new, with the addresses of before.
    pub fn remembered(data: &Path) -> Self {
        let file = data.join("previews.json");
        let kept = fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        let file = Some(file);
        Self(Arc::default(), Arc::new(Mutex::new(Book { file, kept })))
    }

    fn book(&self) -> MutexGuard<'_, Book> {
        self.1.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The project and folder of an address that Nagi gave to a page before.
    fn known(&self, url: &str) -> Option<Kept> {
        let url = url::Url::parse(url).ok()?;
        if url.scheme() != "http" || url.host_str() != Some("127.0.0.1") {
            return None;
        }
        let port = url.port()?;
        let book = self.book();
        let now = book.kept.iter().find(|k| k.port == port);
        now.or_else(|| book.kept.iter().rev().find(|k| k.before.contains(&port)))
            .cloned()
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Preview>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn stop_where(&self, matches: impl Fn(&str, &Preview) -> bool) {
        let stopped: Vec<_> = self
            .lock()
            .extract_if(|workspace, preview| matches(workspace, preview))
            .collect();
        stopped.into_iter().for_each(|(_, p)| end(p.running));
    }

    pub fn stop(&self, workspace_id: &str) {
        self.stop_where(|name, _| name.split(FOLDER).next() == Some(workspace_id));
    }

    /// The address where a folder's files are served, the same one as long as Nagi runs. So a page
    /// that is open shows what changed when it is loaded again.
    pub fn folder(&self, workspace_id: &str, root: &Path) -> Result<String> {
        let name = format!("{workspace_id}{FOLDER}{}", root.display());
        let mut all = self.lock();
        if let Some(Running::Static { port, .. }) = all.get(&name).map(|p| &p.running) {
            return Ok(format!("http://127.0.0.1:{port}/"));
        }
        let before = self.book().port(workspace_id, root);
        let (running, port, url) = serve(root, before)?;
        let run_id = None;
        all.insert(name, Preview { running, run_id });
        self.book().keep(workspace_id, root, port);
        Ok(url)
    }

    /// Whether a file behind this address changed since it was given out, such as by an undo. Says
    /// so once, until the page has been loaded again.
    fn changed(&self, url: &str) -> bool {
        let Some(asked) = url::Url::parse(url).ok().and_then(|url| url.port()) else {
            return false;
        };
        let all = self.lock();
        let given = all.values().find_map(|p| match &p.running {
            Running::Static { port, given, .. } if *port == asked => Some(given.clone()),
            _ => None,
        });
        drop(all);
        let Some(given) = given else {
            return false;
        };
        let mut given = given.lock().unwrap_or_else(|e| e.into_inner());
        let changed = given.iter().any(|(file, then)| age(file) != *then);
        if changed {
            given.clear();
        }
        changed
    }

    /// Stops the preview of a run's files, before those files go away.
    pub fn stop_run(&self, run_id: &str) {
        self.stop_where(|_, p| p.run_id.as_deref() == Some(run_id));
    }

    /// Leaves a newer preview of the same project alone.
    fn stop_command(&self, tree: &Arc<Tree>) {
        self.stop_where(|_, p| matches!(&p.running, Running::Command(t) if Arc::ptr_eq(t, tree)));
    }

    #[cfg(test)]
    pub fn any(&self, workspace_id: &str) -> bool {
        self.lock().contains_key(workspace_id)
    }

    pub fn stop_all(&self) {
        self.stop_where(|_, _| true);
    }

    /// Replaces the project's preview. A command still has to say its address.
    fn start(
        &self,
        workspace_id: &str,
        run_id: Option<&str>,
        root: &Path,
        command: Option<&str>,
    ) -> Result<Started> {
        self.stop_where(|name, _| name == workspace_id);
        let (running, started) = match command.filter(|c| !c.trim().is_empty()) {
            None => {
                let (running, _, url) = serve(root, None)?;
                (running, Started::Ready(url))
            }
            Some(line) => {
                let (tree, lines) = run_command(root, line)?;
                (
                    Running::Command(tree.clone()),
                    Started::Waiting { tree, lines },
                )
            }
        };
        let preview = Preview {
            running,
            run_id: run_id.map(Into::into),
        };
        let old = self.lock().insert(workspace_id.into(), preview);
        old.into_iter().for_each(|p| end(p.running));
        Ok(started)
    }

    fn address(&self, started: Started) -> Result<String> {
        match started {
            Started::Ready(url) => Ok(url),
            Started::Waiting { tree, lines } => {
                wait_for_url(&lines).inspect_err(|_| self.stop_command(&tree))
            }
        }
    }
}

enum Started {
    Ready(String),
    Waiting {
        tree: Arc<Tree>,
        lines: mpsc::Receiver<String>,
    },
}

fn end(running: Running) {
    match running {
        Running::Static { stop, port, .. } => {
            stop.store(true, Ordering::Relaxed);
            // Wakes the blocked accept call so the thread can end.
            let _ = TcpStream::connect((Ipv4Addr::LOCALHOST, port));
        }
        Running::Command(tree) => tree.kill(),
    }
}

fn mime(path: &Path) -> &'static str {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    match ext.to_ascii_lowercase().as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "wasm" => "application/wasm",
        "mp4" => "video/mp4",
        "pdf" => "application/pdf",
        "txt" | "md" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn percent_decode(text: &str) -> Option<String> {
    let mut out = Vec::with_capacity(text.len());
    let mut bytes = text.bytes();
    while let Some(b) = bytes.next() {
        if b != b'%' {
            out.push(b);
            continue;
        }
        let digit = |b: Option<u8>| (b? as char).to_digit(16);
        out.push((digit(bytes.next())? * 16 + digit(bytes.next())?) as u8);
    }
    String::from_utf8(out).ok()
}

/// Opens one file for the preview. Dotfiles such as `.env` are never served.
fn load(root: &Path, target: &str) -> Option<(fs::File, PathBuf)> {
    let path = percent_decode(target.split(['?', '#']).next()?)?;
    let relative = path.trim_matches('/');
    if relative.split(['/', '\\']).any(|p| p.starts_with('.')) {
        return None;
    }
    let mut file = resolve(root, relative).ok()?;
    if file.is_dir() {
        file = resolve(
            root,
            format!("{relative}/index.html").trim_start_matches('/'),
        )
        .ok()?;
    }
    let rel_real = file.strip_prefix(root).ok()?;
    if rel_real.components().any(|c| match c {
        std::path::Component::Normal(name) => name.to_string_lossy().starts_with('.'),
        _ => false,
    }) {
        return None;
    }
    Some((fs::File::open(&file).ok()?, file))
}

fn respond(mut stream: TcpStream, root: &Path, port: u16, given: &Given) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    stream.set_write_timeout(Some(Duration::from_secs(10)))?;
    let mut head = BufReader::new((&stream).take(16 * 1024));
    let mut first = String::new();
    head.read_line(&mut first)?;
    let mut host = String::new();
    loop {
        let mut line = String::new();
        if head.read_line(&mut line)? == 0 || line.trim().is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("host") {
                host = value.trim().to_string();
            }
        }
    }
    let mut parts = first.split_whitespace();
    let (method, target) = (parts.next().unwrap_or(""), parts.next().unwrap_or("/"));
    // Checking Host stops other sites reaching this server by DNS rebinding.
    let local = host == format!("127.0.0.1:{port}");
    let text =
        |t: &'static str| -> (u64, Box<dyn Read>) { (t.len() as u64, Box::new(t.as_bytes())) };
    let (status, (length, body), kind) = if !local {
        ("403 Forbidden", text("Forbidden"), "text/plain")
    } else if method != "GET" && method != "HEAD" {
        ("405 Method Not Allowed", text(""), "text/plain")
    } else {
        match load(root, target) {
            // Streamed, so a large video does not have to fit in memory.
            Some((file, path)) => {
                let about = file.metadata()?;
                let mut given = given.lock().unwrap_or_else(|e| e.into_inner());
                if given.len() < MOST_GIVEN {
                    given.insert(path.clone(), about.modified().ok());
                }
                ("200 OK", (about.len(), Box::new(file) as _), mime(&path))
            }
            None => ("404 Not Found", text("Not found"), "text/plain"),
        }
    };
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {length}\r\n\
         Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n\
         Cross-Origin-Resource-Policy: same-origin\r\nConnection: close\r\n\r\n"
    )?;
    if method != "HEAD" {
        std::io::copy(&mut body.take(length), &mut stream)?;
    }
    stream.flush()
}

/// On this port if it is free, or else on any.
fn serve(root: &Path, port: Option<u16>) -> Result<(Running, u16, String)> {
    let on = |port| TcpListener::bind((Ipv4Addr::LOCALHOST, port));
    let socket = match port.map(on) {
        Some(Ok(socket)) => socket,
        _ => on(0)?,
    };
    let port = socket.local_addr()?.port();
    let stop = Arc::new(AtomicBool::new(false));
    let given = Given::default();
    let (flag, root, gives) = (stop.clone(), root.to_path_buf(), given.clone());
    std::thread::spawn(move || {
        for stream in socket.incoming().flatten() {
            if flag.load(Ordering::Relaxed) {
                break;
            }
            let (root, given) = (root.clone(), gives.clone());
            std::thread::spawn(move || respond(stream, &root, port, &given));
        }
    });
    Ok((
        Running::Static { stop, port, given },
        port,
        format!("http://127.0.0.1:{port}/"),
    ))
}

/// The first loopback address a dev server prints, without colour codes.
pub(crate) fn find_url(line: &str) -> Option<String> {
    let mut clean = String::new();
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            chars.by_ref().find(|c| c.is_ascii_alphabetic());
        } else {
            clean.push(c);
        }
    }
    let start = clean.find("http://").or_else(|| clean.find("https://"))?;
    let raw = clean[start..].split_whitespace().next()?;
    let url = url::Url::parse(raw.trim_end_matches([',', '.', ')'])).ok()?;
    matches!(url.host_str()?, "localhost" | "127.0.0.1" | "[::1]").then(|| url.to_string())
}

fn drain_lines(pipe: impl Read, limit: usize, tx: mpsc::Sender<String>) {
    let mut reader = BufReader::new(pipe);
    let mut line = Vec::new();
    loop {
        let buf = match reader.fill_buf() {
            Ok([]) => break,
            Ok(buf) => buf,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        };
        let newline = buf.iter().position(|&b| b == b'\n');
        let piece = match newline {
            Some(i) => &buf[..i],
            None => buf,
        };
        let room = limit.saturating_sub(line.len());
        line.extend_from_slice(&piece[..piece.len().min(room)]);
        let consumed = newline.map_or(buf.len(), |i| i + 1);
        reader.consume(consumed);
        if newline.is_some() {
            if tx
                .send(String::from_utf8_lossy(&line).into_owned())
                .is_err()
            {
                let _ = std::io::copy(&mut reader, &mut std::io::sink());
                return;
            }
            line.clear();
        }
    }
    if !line.is_empty() {
        let _ = tx.send(String::from_utf8_lossy(&line).into_owned());
    }
}

/// A line of the person's own, as a shell reads it, without a window.
pub(crate) fn shell(line: &str) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("cmd.exe");
        c.raw_arg(format!("/D /S /C \"{line}\""));
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        c
    }
    #[cfg(unix)]
    {
        let mut c = Command::new("sh");
        c.args(["-c", line]);
        crate::job::group(&mut c);
        c.env("PATH", crate::host::search_path());
        c
    }
}

fn run_command(root: &Path, line: &str) -> Result<(Arc<Tree>, mpsc::Receiver<String>)> {
    let mut child = shell(line)
        .current_dir(plain(root))
        .env("BROWSER", "none")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let tree = Tree::new(&child);
    let (tx, rx) = mpsc::channel();
    let pipes: [Option<Box<dyn Read + Send>>; 2] = [
        child.stdout.take().map(|p| Box::new(p) as _),
        child.stderr.take().map(|p| Box::new(p) as _),
    ];
    for pipe in pipes.into_iter().flatten() {
        let tx = tx.clone();
        // Keeps draining after the address is found, or the server would block.
        std::thread::spawn(move || drain_lines(pipe, MAX_OUTPUT_LINE, tx));
    }
    let waited = tree.clone();
    std::thread::spawn(move || waited.wait(child));
    Ok((tree, rx))
}

fn wait_for_url(lines: &mpsc::Receiver<String>) -> Result<String> {
    let start = Instant::now();
    let mut last = String::new();
    loop {
        let left = START_LIMIT.saturating_sub(start.elapsed());
        match lines.recv_timeout(left) {
            Ok(line) => {
                if let Some(url) = find_url(&line) {
                    return Ok(url);
                }
                if !line.trim().is_empty() {
                    last = line.trim().chars().take(300).collect();
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                return Err(AppError::Unavailable(
                    "The preview command did not print a local address within 45 seconds.".into(),
                ))
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err(AppError::Unavailable(format!(
                    "The preview command stopped. {last}"
                )))
            }
        }
    }
}

/// Serves a page that a build made once more, before a tab from the last time shows it. Only a
/// folder that Nagi served before, and only while it still belongs to a trusted project. When
/// another program has its port by now, this is where the page is instead.
pub(crate) fn again(app: &AppHandle, url: &str) -> Option<String> {
    let previews = app.state::<Previews>();
    let kept = previews.known(url)?;
    let store = app.state::<Store>();
    let project = project_root(&store, &kept.workspace);
    let own = project.is_ok_and(|root| root == kept.root) || crate::t3::is_copy(app, &kept.root);
    if own && require_trusted(&store, &kept.workspace).is_ok() {
        let now = previews.folder(&kept.workspace, &kept.root).ok()?;
        return moved(url, &now);
    }
    None
}

/// The same page under the address its folder has now. None when nothing changed.
fn moved(url: &str, now: &str) -> Option<String> {
    let mut url = url::Url::parse(url).ok()?;
    let port = url::Url::parse(now).ok()?.port();
    if url.port() == port {
        return None;
    }
    url.set_port(port).ok()?;
    Some(url.into())
}

/// Starts the preview of a project, or of the files a run proposes for it.
#[cfg(test)]
pub(crate) fn start(
    store: &Store,
    agents: &Agents,
    workspace_id: &str,
    command: Option<&str>,
    run_id: Option<&str>,
) -> Result<String> {
    start_in(store, agents, workspace_id, command, run_id, None)
}

/// Starts the preview of a project, a thread's worktree, or the files a run proposes for it.
pub(crate) fn start_in(
    store: &Store,
    agents: &Agents,
    workspace_id: &str,
    command: Option<&str>,
    run_id: Option<&str>,
    thread_id: Option<&str>,
) -> Result<String> {
    let previews = agents.previews();
    let project = project_root(store, workspace_id)?;
    require_trusted(store, workspace_id)?;
    let start = |root: PathBuf| previews.start(workspace_id, run_id, &root, command);
    let started = match run_id {
        Some(run) => review::with_copy(store, agents, workspace_id, run, start)?,
        None => {
            let root = thread_id
                .and_then(|tid| crate::commits::work_of(store, tid).ok())
                .filter(|w| w.workspace_id == workspace_id)
                .map(|w| w.folder)
                .unwrap_or(project);
            start(root)?
        }
    };
    previews.address(started)
}

#[tauri::command(async)]
pub fn preview_start(
    store: State<'_, Store>,
    agents: State<'_, Agents>,
    workspace_id: String,
    command: Option<String>,
    run_id: Option<String>,
    thread_id: Option<String>,
) -> Result<String> {
    start_in(
        &store,
        &agents,
        &workspace_id,
        command.as_deref(),
        run_id.as_deref(),
        thread_id.as_deref(),
    )
}

/// Whether an open page of a project is older than its files.
#[tauri::command(async)]
pub fn preview_changed(previews: State<'_, Previews>, url: String) -> bool {
    previews.changed(&url)
}

#[tauri::command(async)]
pub fn preview_stop(previews: State<'_, Previews>, workspace_id: String) -> Result<()> {
    previews.stop(&workspace_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(port: u16, head: &str) -> String {
        let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        s.write_all(head.as_bytes()).unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).unwrap();
        out
    }

    #[test]
    fn a_folder_has_the_same_address_after_a_restart() {
        let data = tempfile::tempdir().unwrap();
        let root = data.path().join("site");
        fs::create_dir(&root).unwrap();
        let first = Previews::remembered(data.path());
        let url = first.folder("a", &root).unwrap();
        first.stop_all();
        // The thread lets go of the port a moment after it was told to.
        std::thread::sleep(Duration::from_millis(200));

        let second = Previews::remembered(data.path());
        let kept = second.known(&format!("{url}sub/page.html")).unwrap();
        assert_eq!((kept.workspace.as_str(), &kept.root), ("a", &root));
        assert_eq!(second.folder("a", &root).unwrap(), url);
        assert_ne!(second.folder("b", &root).unwrap(), url);
        // Another program has the port by now.
        second.stop_all();
        std::thread::sleep(Duration::from_millis(200));
        let port = kept.port;
        let _other = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).unwrap();
        let third = Previews::remembered(data.path());
        let now = third.folder("a", &root).unwrap();
        assert_ne!(now, url);
        let page = format!("{url}sub/page.html?a=1");
        assert_eq!(third.known(&page).unwrap().root, root);
        assert_eq!(moved(&page, &now), Some(format!("{now}sub/page.html?a=1")));
        assert_eq!(moved(&format!("{now}x"), &now), None);
        third.stop_all();
        for other in [
            "http://127.0.0.1:1/",
            "http://localhost/",
            "https://example.com/",
        ] {
            assert!(second.known(other).is_none(), "{other}");
        }
        second.stop_all();
    }

    #[test]
    fn a_page_is_old_once_its_file_was_changed() {
        let data = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(data.path()).unwrap();
        let file = root.join("page.html");
        fs::write(&file, "four herbs").unwrap();
        let previews = Previews::default();
        let url = format!("{}page.html", previews.folder("a", &root).unwrap());
        assert!(!previews.changed(&url), "nobody has seen it yet");
        let port = url::Url::parse(&url).unwrap().port().unwrap();
        let get = format!("GET /page.html HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n");
        assert!(request(port, &get).ends_with("four herbs"));
        assert!(!previews.changed(&url));
        fs::write(&file, "three herbs").unwrap();
        let later = SystemTime::now() + Duration::from_secs(2);
        let open = fs::File::options().write(true).open(&file).unwrap();
        open.set_modified(later).unwrap();
        assert!(previews.changed(&url));
        assert!(!previews.changed(&url), "said once");
        assert!(!previews.changed("https://example.com/"));
        previews.stop_all();
    }

    #[test]
    fn serves_the_project_and_nothing_else() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("app/sub dir")).unwrap();
        fs::write(dir.path().join("secret.txt"), "outside").unwrap();
        let root = fs::canonicalize(dir.path().join("app")).unwrap();
        fs::write(root.join("index.html"), "<h1>home</h1>").unwrap();
        fs::write(root.join("sub dir/index.html"), "sub").unwrap();
        fs::write(root.join(".env"), "KEY=1").unwrap();
        let (running, _, url) = serve(&root, None).unwrap();
        let Running::Static { port, .. } = running else {
            unreachable!()
        };
        assert!(url.ends_with(&format!(":{port}/")));
        let get = |p: &str| {
            request(
                port,
                &format!("GET {p} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"),
            )
        };
        assert!(get("/").contains("<h1>home</h1>"));
        assert!(get("/sub%20dir/?v=1").ends_with("sub"));
        for bad in [
            "/.env",
            "/%2eenv",
            "/../secret.txt",
            "/%2e%2e/secret.txt",
            "/..%5csecret.txt",
            "/C:/x",
            "/%zz",
        ] {
            assert!(get(bad).starts_with("HTTP/1.1 404"), "{bad} was served");
        }
        let rebound = request(port, "GET / HTTP/1.1\r\nHost: evil.example\r\n\r\n");
        assert!(rebound.starts_with("HTTP/1.1 403"));
        end(running);
    }

    #[test]
    fn a_folder_keeps_its_address_until_its_project_goes() {
        let dir = tempfile::tempdir().unwrap();
        let (one, two) = (dir.path().join("one"), dir.path().join("two"));
        for folder in [&one, &two] {
            fs::create_dir_all(folder).unwrap();
        }
        let previews = Previews::default();
        let url = previews.folder("w", &one).unwrap();
        assert_eq!(previews.folder("w", &one).unwrap(), url);
        assert_ne!(previews.folder("w", &two).unwrap(), url);
        previews.start("w", None, &two, None).unwrap();
        assert_eq!(previews.folder("w", &one).unwrap(), url);
        previews.folder("w2", &one).unwrap();
        previews.stop("w");
        assert_eq!(previews.lock().len(), 1);
        previews.stop_all();
    }

    #[test]
    fn finds_only_local_addresses() {
        let vite =
            "  \x1b[32m➜\x1b[39m  Local:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m";
        assert_eq!(find_url(vite).as_deref(), Some("http://localhost:5173/"));
        assert_eq!(find_url("docs at https://example.com"), None);
        assert_eq!(find_url("ready"), None);
    }

    #[cfg(windows)]
    #[test]
    fn a_command_that_gave_up_does_not_stop_a_newer_preview() {
        let dir = tempfile::tempdir().unwrap();
        let previews = Previews::default();
        let command = |line| {
            let started = previews.start("w", None, dir.path(), Some(line)).unwrap();
            let Started::Waiting { tree, .. } = started else {
                unreachable!()
            };
            tree
        };
        let older = command("exit /b 1");
        let newer = command("ping -n 90 127.0.0.1 >nul");
        previews.stop_command(&older);
        assert!(previews.lock().contains_key("w"));
        previews.stop_command(&newer);
        assert!(previews.lock().is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn refuses_dotfile_reached_through_in_project_junction() {
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path().join("app");
        fs::create_dir_all(app.join(".secrets")).unwrap();
        fs::write(app.join(".secrets/key.txt"), "top-secret").unwrap();
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(app.join("public"))
            .arg(app.join(".secrets"))
            .output()
            .unwrap();
        assert!(made.status.success());
        let root = fs::canonicalize(&app).unwrap();
        assert!(load(&root, "/public/key.txt").is_none());
    }

    #[cfg(windows)]
    #[test]
    fn a_command_that_stops_says_why() {
        let dir = tempfile::tempdir().unwrap();
        let (_, lines) = run_command(dir.path(), "echo missing script& exit /b 1").unwrap();
        let e = wait_for_url(&lines).unwrap_err().to_string();
        assert!(e.contains("missing script"), "{e}");
    }

    #[test]
    fn caps_dev_server_output_lines_and_keeps_draining() {
        let mut payload = vec![b'x'; 200 * 1024];
        payload.extend_from_slice(b"\nready at http://localhost:5173/\n");
        payload.extend_from_slice(&vec![b'y'; 64 * 1024]);
        let (tx, rx) = mpsc::channel();
        let reader = std::thread::spawn(move || {
            drain_lines(std::io::Cursor::new(payload), 1024, tx);
        });
        let first = rx.recv().unwrap();
        assert_eq!(first.len(), 1024);
        assert_eq!(wait_for_url(&rx).unwrap(), "http://localhost:5173/");
        drop(rx);
        reader.join().unwrap();
    }
}
