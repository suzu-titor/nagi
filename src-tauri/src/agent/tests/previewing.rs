//! Looking at a run's proposed files before deciding about them.
use super::*;
use crate::preview;
use std::{
    io::{Read, Write},
    net::TcpStream,
};

fn start(w: &World, command: Option<&str>, run: Option<&str>) -> Result<String> {
    preview::start(&w.store, &w.agents, &w.project, command, run)
}

/// What a browser would get from this address. None once nothing answers.
fn page(url: &str) -> Option<String> {
    let host = url.strip_prefix("http://")?.trim_end_matches('/');
    let mut stream = TcpStream::connect(host).ok()?;
    write!(stream, "GET / HTTP/1.1\r\nHost: {host}\r\n\r\n").ok()?;
    let mut said = String::new();
    stream.read_to_string(&mut said).ok()?;
    (!said.is_empty()).then_some(said)
}

fn stops(url: &str) {
    eventually("the preview stops", || page(url).is_none());
}

#[test]
fn proposed_files_can_be_looked_at_until_they_are_decided_about() {
    let w = World::new();
    fs::write(w.root.join("index.html"), "before").unwrap();
    let t = w.thread();
    w.open("one", &t, &[("index.html", "proposed")]);
    w.open("two", &t, &[("index.html", "also proposed")]);

    let project = start(&w, None, None).unwrap();
    assert!(page(&project).unwrap().ends_with("before"));
    // One preview for each project, whatever it shows.
    let one = start(&w, None, Some("one")).unwrap();
    stops(&project);
    assert!(page(&one).unwrap().ends_with("proposed"));

    // Deciding about something else leaves it alone.
    review::reject(&w.store, &w.agents, "two").unwrap();
    assert!(page(&one).is_some());
    review::accept(&w.store, &w.agents, "one", &["index.html".into()]).unwrap();
    stops(&one);
    let project = start(&w, None, None).unwrap();
    assert!(page(&project).unwrap().ends_with("proposed"));
    w.agents.previews().stop(&w.project);
    stops(&project);
}

#[test]
fn only_finished_undecided_changes_of_this_project_can_be_looked_at() {
    let w = World::new();
    let t = w.thread();
    let copy = w.open("gone", &t, &[("a.txt", "x")]);
    git::discard(&w.root, &copy).unwrap();
    w.open("open", &t, &[("a.txt", "x")]);
    w.past("nothing", &t);
    let why = |run: &str| start(&w, None, Some(run)).unwrap_err().to_string();
    assert!(why("gone").contains("is gone"));
    assert!(why("nothing").contains("already handled"));
    assert!(why("unknown").contains("no longer exists"));

    w.live("open", None);
    assert!(why("open").contains("Wait for the agent"));
    w.end("open", "done", "open");

    w.sql(
        "INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at)
         VALUES ('other', 'Other', NULL, 1, 1, 1);
         UPDATE agent_runs SET workspace_id = 'other' WHERE id = 'open'",
    );
    assert!(why("open").contains("different project"));
    w.sql(&format!(
        "UPDATE agent_runs SET workspace_id = '{0}' WHERE id = 'open';
         UPDATE workspaces SET trusted = 0 WHERE id = '{0}'",
        w.project
    ));
    assert!(why("open").contains("run code"));
    w.sql("UPDATE workspaces SET trusted = 1");
    assert!(start(&w, None, Some("open")).is_ok());
    w.agents.previews().stop_all();
}

/// Windows keeps a folder that a program works in, so a copy can only go away
/// if the program that shows it has really ended.
#[cfg(windows)]
#[test]
fn a_dev_command_that_shows_a_copy_ends_before_the_copy_goes() {
    let command = format!(
        "echo at http://127.0.0.1:1/& start /b {0}& {0}",
        script::FOREVER
    );
    let w = World::new();
    let t = w.thread();
    let rejected = w.open("rejected", &t, &[("a.txt", "x")]);
    let left = w.open("left", &t, &[("a.txt", "x")]);
    let continued = w.open("continued", &t, &[("a.txt", "x")]);

    start(&w, Some(&command), Some("rejected")).unwrap();
    review::reject(&w.store, &w.agents, "rejected").unwrap();
    assert!(!rejected.root.exists());

    // An agent that carries on needs the copy for itself.
    start(&w, Some(&command), Some("continued")).unwrap();
    let mut next = w.build(&t, Provider::Codex, w.script(&[script::CODEX_DONE]));
    next.continue_run_id = Some("continued".into());
    let next = start_build(&w.core, next).unwrap();
    assert_eq!(w.ended(&next).0, "done");
    eventually("the copy is free", || {
        let aside = continued.root.with_extension("aside");
        fs::rename(&continued.root, &aside).is_ok() && fs::rename(&aside, &continued.root).is_ok()
    });

    start(&w, Some(&command), Some("left")).unwrap();
    forget(&w.store, &w.agents, &w.project).unwrap();
    assert!(!left.root.exists() && !continued.root.exists());
}
