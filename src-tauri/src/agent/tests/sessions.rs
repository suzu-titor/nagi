#![cfg(windows)]
use super::*;
use script::*;

fn request(w: &World, t: &str, program: &Path, earlier: &[&str]) -> BuildRequest {
    let mut req = w.build(t, Provider::Claude, program.into());
    w.sql("UPDATE threads SET place='{\"kind\":\"project\"}'");
    req.message.earlier = earlier.iter().map(|s| s.to_string()).collect();
    req
}

const SESSION: &str = r#"echo {"type":"system","subtype":"init","session_id":"11111111-1111-4111-a111-111111111111"}"#;
#[test]
fn reuses_the_process_and_resumes_only_the_selected_history() {
    let w = World::new();
    let t = w.thread();
    let log = w.at("starts");
    let cli = w.script(&[
        &format!("echo %*>>\"{}\"", log.display()),
        ":again",
        "set /p line= || exit /b 1",
        SESSION,
        &says("hi"),
        DONE,
        "goto again",
    ]);
    let send = |earlier: &[&str]| {
        let id = start_build(&w.core, request(&w, &t, &cli, earlier)).unwrap();
        assert_eq!(w.ended(&id), ("done".into(), None, "none".into()));
        id
    };
    let a = send(&[]);
    let b = send(&[&a]);
    assert_eq!(read(&log).lines().count(), 1);
    w.agents.pool().clear(None);
    let c = send(&[&a, &b]);
    assert!(read(&log)
        .lines()
        .last()
        .unwrap()
        .contains("--resume 11111111"));
    send(&[&c]);
    assert!(!read(&log).lines().last().unwrap().contains("--resume"));
    w.agents.pool().clear(None);
}

#[test]
fn steering_goes_only_to_a_running_turn() {
    let w = World::new();
    let t = w.thread();
    let sent = w.at("second");
    let ready = w.at("ready");
    let cli = w.script(&[
        "set /p first=",
        SESSION,
        &touch(&ready),
        "set /p second=",
        &format!("echo %second%>\"{}\"", sent.display()),
        DONE,
    ]);
    let id = start_build(&w.core, request(&w, &t, &cli, &[])).unwrap();
    eventually("ready for steering", || {
        ready.exists() && w.agents.steering(&id).is_some()
    });
    session::steer(&w.store, &w.agents, &id, "Change direction", &[]).unwrap();
    assert_eq!(w.ended(&id).0, "done");
    assert!(read(sent).contains("Change direction"));
    assert!(session::steer(&w.store, &w.agents, &id, "late", &[]).is_err());
}
