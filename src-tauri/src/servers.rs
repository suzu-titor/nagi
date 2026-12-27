//! Programs on this computer that wait for connections, and whose project they belong to.
//!
//! One belongs to a project when Nagi started it there, in a terminal, for a build or as the
//! preview, or when it was started with a file of the project. Everything here is read from
//! Windows. No page and no agent can say that a server is theirs.
use crate::{
    agent::{process::Tree, Agents},
    error::{AppError, Result},
    preview::Previews,
    store::Store,
    terminal::{kill_tree, Terminals},
};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap},
    io::{Read, Write},
    net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream},
    path::Path,
    sync::Arc,
    time::Duration,
};
use tauri::{AppHandle, Manager};

/// Longer chains than this are not a person's dev server.
const MOST_PARENTS: usize = 24;
const MOST_SHOWN: usize = 12;
const KNOCK: Duration = Duration::from_millis(400);

/// Something Nagi started, and the project it was started for.
pub(crate) enum Root {
    /// A terminal's shell. What it started is found through the parents of a process.
    Shell(u32),
    /// Everything in it is known to Windows, also after its parents have ended.
    Tree(Arc<Tree>),
    /// Nagi's own small file server.
    Own(u16),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Server {
    pub port: u16,
    pub url: String,
    pub workspace_id: String,
    pub project: String,
    /// The program, such as "node".
    pub program: String,
    /// Only what Nagi started can be stopped from here.
    pub ours: bool,
}

struct Project {
    id: String,
    name: String,
    path: String,
}

struct Owned {
    pid: u32,
    workspace_id: String,
    ours: bool,
}

fn roots(app: &AppHandle) -> Vec<(String, Root)> {
    let mut all = app.state::<Terminals>().roots();
    all.extend(app.state::<Previews>().roots());
    if let Some(agents) = app.try_state::<Agents>() {
        all.extend(agents.roots());
    }
    all
}

fn projects(store: &Store) -> Vec<Project> {
    let read = || -> rusqlite::Result<Vec<Project>> {
        let conn = store.conn();
        let mut q = conn.prepare("SELECT id, name, path FROM workspaces WHERE path IS NOT NULL")?;
        let rows = q.query_map([], |r| {
            Ok(Project {
                id: r.get(0)?,
                name: r.get(1)?,
                path: r.get(2)?,
            })
        })?;
        rows.collect()
    };
    read().unwrap_or_default()
}

/// Written the same way however a program was given it.
fn even(path: &str) -> String {
    path.replace('/', "\\").to_lowercase()
}

/// The project whose folder is named in what a program was started with. The deepest one wins,
/// and a folder counts only as a whole: "app" is not named by "app-2".
fn named<'a>(line: &str, all: &'a [Project]) -> Option<&'a Project> {
    let line = even(line);
    let inside = |p: &&Project| {
        let path = crate::files::plain(Path::new(&p.path));
        let folder = even(&path.to_string_lossy());
        let folder = folder.trim_end_matches('\\');
        // A whole drive names everything on it.
        folder.matches('\\').count() > 0
            && line.match_indices(folder).any(|(at, _)| {
                let next = line[at + folder.len()..].chars().next();
                next.is_none_or(|c| matches!(c, '\\' | '"' | ' '))
            })
    };
    all.iter()
        .filter(inside)
        .max_by_key(|p| p.path.trim_end_matches(['\\', '/']).len())
}

fn owner(pid: u32, roots: &[(String, Root)], projects: &[Project]) -> Option<Owned> {
    let family = system::parents(pid);
    let started = roots.iter().find(|(_, root)| match root {
        Root::Shell(shell) => family.contains(shell),
        Root::Tree(tree) => tree.holds(pid),
        Root::Own(_) => false,
    });
    if let Some((workspace, _)) = started {
        return Some(Owned {
            pid,
            workspace_id: workspace.clone(),
            ours: true,
        });
    }
    let project = named(&system::command_line(pid)?, projects)?;
    Some(Owned {
        pid,
        workspace_id: project.id.clone(),
        ours: false,
    })
}

/// Every port of a project, and who has it.
fn owned(app: &AppHandle) -> BTreeMap<u16, Owned> {
    let (roots, projects) = (roots(app), projects(&app.state::<Store>()));
    let mut known: HashMap<u32, Option<(String, bool)>> = HashMap::new();
    let mut out = BTreeMap::new();
    for (workspace, root) in &roots {
        if let Root::Own(port) = root {
            out.insert(
                *port,
                Owned {
                    pid: std::process::id(),
                    workspace_id: workspace.clone(),
                    ours: true,
                },
            );
        }
    }
    for (port, pid) in system::listening() {
        // Nagi's own doors, such as the one for permissions, belong to nobody's project.
        if pid == std::process::id() || pid <= 4 {
            continue;
        }
        let who = known.entry(pid).or_insert_with(|| {
            owner(pid, &roots, &projects).map(|owned| (owned.workspace_id, owned.ours))
        });
        if let Some((workspace_id, ours)) = who.clone() {
            let owned = Owned {
                pid,
                workspace_id,
                ours,
            };
            out.entry(port).or_insert(owned);
        }
    }
    out
}

/// Whether a port on this computer is one of the project's.
pub(crate) fn belongs(app: &AppHandle, workspace_id: &str, port: u16) -> bool {
    owned(app)
        .get(&port)
        .is_some_and(|o| o.workspace_id == workspace_id)
}

/// Whether it speaks HTTP, and the address that it answers at.
fn answers(port: u16) -> Option<String> {
    let doors = [
        SocketAddr::from((Ipv4Addr::LOCALHOST, port)),
        SocketAddr::from((Ipv6Addr::LOCALHOST, port)),
    ];
    doors.iter().find_map(|door| {
        let mut stream = TcpStream::connect_timeout(door, KNOCK).ok()?;
        stream.set_read_timeout(Some(KNOCK * 3)).ok()?;
        stream.set_write_timeout(Some(KNOCK)).ok()?;
        // Asks for nothing, so no page is built and no log fills up.
        write!(
            stream,
            "HEAD / HTTP/1.1\r\nHost: localhost:{port}\r\nConnection: close\r\n\r\n"
        )
        .ok()?;
        let mut start = [0u8; 5];
        stream.read_exact(&mut start).ok()?;
        (&start == b"HTTP/").then(|| format!("http://localhost:{port}/"))
    })
}

/// The web servers of all projects, those of `workspace_id` first.
#[tauri::command(async)]
pub fn servers_list(app: AppHandle, workspace_id: String) -> Result<Vec<Server>> {
    let names: HashMap<String, String> = projects(&app.state::<Store>())
        .into_iter()
        .map(|p| (p.id, p.name))
        .collect();
    let mut found: Vec<_> = owned(&app).into_iter().collect();
    found.sort_by_key(|(port, o)| (o.workspace_id != workspace_id, *port));
    found.truncate(MOST_SHOWN * 2);
    // At once, because a door that never answers takes its time.
    let shown = std::thread::scope(|s| {
        let asked: Vec<_> = found
            .iter()
            .map(|(port, _)| s.spawn(move || answers(*port)))
            .collect();
        asked
            .into_iter()
            .map(|a| a.join().ok().flatten())
            .collect::<Vec<_>>()
    });
    let all = found.into_iter().zip(shown).filter_map(|((port, o), url)| {
        Some(Server {
            port,
            url: url?,
            project: names.get(&o.workspace_id)?.clone(),
            program: system::program(o.pid),
            workspace_id: o.workspace_id,
            ours: o.ours,
        })
    });
    Ok(all.take(MOST_SHOWN).collect())
}

/// Ends a server that Nagi started. Looked up again, as the port may be somebody else's by now.
#[tauri::command(async)]
pub fn servers_stop(app: AppHandle, port: u16) -> Result<()> {
    let Some(owned) = owned(&app).remove(&port) else {
        return Ok(());
    };
    if !owned.ours {
        return Err(AppError::Forbidden(
            "Nagi did not start this one. Stop it where it was started.".into(),
        ));
    }
    if owned.pid == std::process::id() {
        app.state::<Previews>().stop(&owned.workspace_id);
    } else {
        kill_tree(owned.pid);
    }
    Ok(())
}

#[cfg(windows)]
mod system {
    use super::MOST_PARENTS;
    use std::{collections::HashMap, path::Path};
    use windows::{
        core::PWSTR,
        Wdk::System::Threading::{NtQueryInformationProcess, PROCESSINFOCLASS},
        Win32::{
            Foundation::{CloseHandle, FILETIME, HANDLE, UNICODE_STRING},
            NetworkManagement::IpHelper::*,
            Networking::WinSock::{AF_INET, AF_INET6},
            System::{
                Diagnostics::ToolHelp::*,
                Threading::{
                    GetProcessTimes, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
                    PROCESS_QUERY_LIMITED_INFORMATION,
                },
            },
        },
    };

    /// What a process was started with, as one line. Windows has had it since 8.1.
    const COMMAND_LINE: PROCESSINFOCLASS = PROCESSINFOCLASS(60);
    const MOST_BYTES: u32 = 64 * 1024;

    struct Open(HANDLE);
    impl Open {
        fn process(pid: u32) -> Option<Self> {
            unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }
                .ok()
                .map(Self)
        }
    }
    impl Drop for Open {
        fn drop(&mut self) {
            let _ = unsafe { CloseHandle(self.0) };
        }
    }

    /// One table of Windows, in memory that is aligned for its rows.
    fn table(family: u16) -> Vec<u32> {
        let mut size = 0u32;
        let mut room: Vec<u32> = Vec::new();
        for _ in 0..4 {
            let at = (!room.is_empty()).then(|| room.as_mut_ptr().cast());
            let kind = TCP_TABLE_OWNER_PID_LISTENER;
            let said = unsafe { GetExtendedTcpTable(at, &mut size, false, family.into(), kind, 0) };
            if said == 0 && !room.is_empty() {
                return room;
            }
            // It may have grown since.
            room = vec![0; size as usize / 4 + 64];
            size = (room.len() * 4) as u32;
        }
        Vec::new()
    }

    /// The ports that something on this computer waits at, and which process it is.
    pub fn listening() -> Vec<(u16, u32)> {
        let port = |raw: u32| u16::from_be(raw as u16);
        let mut out = Vec::new();
        let four = table(AF_INET.0);
        if let Some(count) = four.first() {
            let rows = four[1..]
                .as_chunks::<{ size_of::<MIB_TCPROW_OWNER_PID>() / 4 }>()
                .0;
            // State, address, port, the other address and port, process.
            out.extend(
                rows.iter()
                    .take(*count as usize)
                    .map(|r| (port(r[2]), r[5])),
            );
        }
        let six = table(AF_INET6.0);
        if let Some(count) = six.first() {
            let rows = six[1..]
                .as_chunks::<{ size_of::<MIB_TCP6ROW_OWNER_PID>() / 4 }>()
                .0;
            // Address in four, scope, port, the same of the other side, state, process.
            out.extend(
                rows.iter()
                    .take(*count as usize)
                    .map(|r| (port(r[5]), r[13])),
            );
        }
        out.sort_unstable();
        out.dedup();
        out
    }

    fn born(pid: u32) -> Option<u64> {
        let process = Open::process(pid)?;
        let mut times = [FILETIME::default(); 4];
        let [made, gone, kernel, user] = &mut times;
        unsafe { GetProcessTimes(process.0, made, gone, kernel, user) }.ok()?;
        Some((u64::from(made.dwHighDateTime) << 32) | u64::from(made.dwLowDateTime))
    }

    fn family() -> HashMap<u32, u32> {
        let mut out = HashMap::new();
        let Ok(all) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else {
            return out;
        };
        let all = Open(all);
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut more = unsafe { Process32FirstW(all.0, &mut entry) }.is_ok();
        while more {
            out.insert(entry.th32ProcessID, entry.th32ParentProcessID);
            more = unsafe { Process32NextW(all.0, &mut entry) }.is_ok();
        }
        out
    }

    /// What started a process, and what started that. A parent that is younger than its child
    /// only has the number of one that has ended.
    pub fn parents(pid: u32) -> Vec<u32> {
        let family = family();
        let mut out = vec![pid];
        let (mut at, mut age) = (pid, born(pid));
        while out.len() < MOST_PARENTS {
            let Some(up) = family.get(&at).copied().filter(|p| !out.contains(p)) else {
                break;
            };
            let older = born(up);
            if older.is_none() || age.is_none() || older > age {
                break;
            }
            out.push(up);
            (at, age) = (up, older);
        }
        out
    }

    pub fn command_line(pid: u32) -> Option<String> {
        let process = Open::process(pid)?;
        // As pointers, so that the header at its start is aligned.
        let mut room = vec![0u64; MOST_BYTES as usize / 8];
        let mut size = 0;
        let at = room.as_mut_ptr().cast();
        unsafe { NtQueryInformationProcess(process.0, COMMAND_LINE, at, MOST_BYTES, &mut size) }
            .ok()
            .ok()?;
        let said = unsafe { &*room.as_ptr().cast::<UNICODE_STRING>() };
        if said.Buffer.is_null() {
            return None;
        }
        let words =
            unsafe { std::slice::from_raw_parts(said.Buffer.0, usize::from(said.Length) / 2) };
        Some(String::from_utf16_lossy(words))
    }

    pub fn program(pid: u32) -> String {
        let read = || {
            let process = Open::process(pid)?;
            let mut room = [0u16; 1024];
            let mut size = room.len() as u32;
            let to = PWSTR(room.as_mut_ptr());
            unsafe { QueryFullProcessImageNameW(process.0, PROCESS_NAME_WIN32, to, &mut size) }
                .ok()?;
            let path = String::from_utf16_lossy(&room[..size as usize]);
            Some(Path::new(&path).file_stem()?.to_string_lossy().into_owned())
        };
        read().unwrap_or_default()
    }
}

#[cfg(not(windows))]
mod system {
    pub fn listening() -> Vec<(u16, u32)> {
        Vec::new()
    }
    pub fn parents(pid: u32) -> Vec<u32> {
        vec![pid]
    }
    pub fn command_line(_: u32) -> Option<String> {
        None
    }
    pub fn program(_: u32) -> String {
        String::new()
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn project(id: &str, path: &str) -> Project {
        Project {
            id: id.into(),
            name: id.into(),
            path: path.into(),
        }
    }

    #[test]
    fn a_program_belongs_to_the_deepest_folder_it_was_started_with() {
        let all = [
            project("shop", r"C:\code\shop"),
            project("admin", r"C:\code\shop\admin"),
        ];
        let of = |line: &str| named(line, &all).map(|p| p.id.as_str());
        assert_eq!(
            of(r#"node "C:\Code\shop\node_modules\vite\bin\vite.js""#),
            Some("shop")
        );
        assert_eq!(of("node c:/code/shop/admin/server.js"), Some("admin"));
        assert_eq!(of(r"node C:\code\shop-two\server.js"), None);
        assert_eq!(of("postgres -D C:\\data"), None);
    }

    #[test]
    fn windows_says_who_waits_at_a_port_and_who_started_it() {
        let door = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = door.local_addr().unwrap().port();
        let me = std::process::id();
        assert!(system::listening().contains(&(port, me)));
        assert!(system::command_line(me).unwrap().contains("nagi"));
        assert!(!system::program(me).is_empty());

        let mut child = std::process::Command::new("cmd")
            .args(["/c", "ping -n 20 127.0.0.1 >nul"])
            .spawn()
            .unwrap();
        assert!(system::parents(child.id()).contains(&me));
        let all = [project("other", r"C:\nowhere\at\all")];
        let mine = |root| owner(child.id(), &[("mine".into(), root)], &all);
        assert!(mine(Root::Shell(me)).is_some_and(|o| o.ours && o.workspace_id == "mine"));
        assert!(mine(Root::Shell(4)).is_none());
        kill_tree(child.id());
        let _ = child.wait();
    }

    #[test]
    fn only_what_speaks_http_is_a_web_server() {
        let quiet = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        assert!(answers(quiet.local_addr().unwrap().port()).is_none());
        let web = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = web.local_addr().unwrap().port();
        let served = std::thread::spawn(move || {
            let (mut stream, _) = web.accept().unwrap();
            let mut asked = [0u8; 256];
            let _ = stream.read(&mut asked);
            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
        });
        assert_eq!(answers(port), Some(format!("http://localhost:{port}/")));
        served.join().unwrap();
    }
}
