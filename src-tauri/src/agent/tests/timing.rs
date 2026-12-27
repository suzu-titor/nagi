use super::*;
use crate::{
    agent::timed::{self, Began, Plan, When},
    commits::WorkPlace,
    store::now_ms,
};
use chrono::{TimeZone, Utc};
use chrono_tz::Europe::Berlin;

const MINUTE: i64 = 60_000;

fn plan(w: &World, when: When, same_thread: bool) -> Plan {
    Plan {
        id: None,
        workspace_id: w.project.clone(),
        title: "Check the packages".into(),
        text: "Look for old packages.".into(),
        provider: "claude".into(),
        model: None,
        effort: None,
        fast: false,
        permission: None,
        place: Some(WorkPlace::Copy),
        when,
        same_thread,
    }
}

fn soon(w: &World, now: i64, same_thread: bool) -> String {
    let when = When::Every { minutes: 60 };
    timed::save(&w.store, &plan(w, when, same_thread), now).unwrap()
}

fn task(w: &World) -> timed::Task {
    timed::list(&w.store).unwrap().remove(0)
}

fn at(day: u32, hour: u32, minute: u32) -> i64 {
    let time = Berlin.with_ymd_and_hms(2027, 3, day, hour, minute, 0);
    time.unwrap().timestamp_millis()
}

#[test]
fn the_next_time_follows_the_days_the_beat_and_the_clocks() {
    let days = |time: &str, days: &[u32]| When::Days {
        time: time.into(),
        days: days.into(),
    };
    // The first of March 2027 is a Monday.
    let working = days("09:30", &[1, 2, 3, 4, 5]);
    let next = |when: &When, after| when.next(after, after, &Berlin);
    assert_eq!(next(&working, at(1, 9, 0)), Some(at(1, 9, 30)));
    assert_eq!(next(&working, at(1, 9, 30)), Some(at(2, 9, 30)));
    assert_eq!(next(&working, at(5, 10, 0)), Some(at(8, 9, 30)));
    assert_eq!(next(&days("09:30", &[1]), at(1, 9, 30)), Some(at(8, 9, 30)));
    // On the 28th the clocks go from two to three.
    let night = days("02:30", &[0, 1, 2, 3, 4, 5, 6]);
    assert_eq!(next(&night, at(28, 0, 0)), Some(at(28, 3, 0)));
    assert_eq!(next(&night, at(28, 3, 0)), Some(at(29, 2, 30)));

    let every = When::Every { minutes: 60 };
    let start = at(1, 9, 0);
    assert_eq!(every.next(start, start, &Utc), Some(start + 60 * MINUTE));
    let late = start + 185 * MINUTE;
    assert_eq!(every.next(start, late, &Utc), Some(start + 240 * MINUTE));
    let once = When::Once { at: start };
    assert_eq!(once.next(0, start - 1, &Utc), Some(start));
    assert_eq!(once.next(0, start, &Utc), None);
}

#[test]
fn what_makes_no_sense_is_not_saved() {
    let w = World::new();
    let now = now_ms();
    let wrong = |change: &dyn Fn(&mut Plan)| {
        let mut plan = plan(&w, When::Every { minutes: 60 }, false);
        change(&mut plan);
        timed::save(&w.store, &plan, now).is_err()
    };
    assert!(wrong(&|p| p.text = "  ".into()));
    assert!(wrong(&|p| p.when = When::Every { minutes: 1 }));
    assert!(wrong(&|p| p.when = When::Once { at: now - 1 }));
    assert!(wrong(&|p| p.provider = "nobody".into()));
    assert!(wrong(&|p| p.when = When::Days {
        time: "25:00".into(),
        days: vec![1],
    }));
    assert!(wrong(&|p| p.when = When::Days {
        time: "09:00".into(),
        days: vec![],
    }));
    w.sql("UPDATE workspaces SET trusted = 0");
    assert!(wrong(&|_| {}), "a project that may run nothing");
    assert!(timed::list(&w.store).unwrap().is_empty());
}

#[test]
fn a_time_starts_it_once_and_a_missed_one_is_only_offered() {
    let w = World::new();
    let start = now_ms();
    let id = soon(&w, start, false);
    let hour = 60 * MINUTE;
    let due = |now, starting| timed::due(&w.store, now, starting).unwrap();
    assert!(due(start + MINUTE, false).is_empty());
    assert_eq!(due(start + hour, false), std::slice::from_ref(&id));
    assert!(due(start + hour, false).is_empty(), "never twice");
    assert_eq!(task(&w).next_at, Some(start + 2 * hour));

    // Closed for a day: one offer for all of it, and nothing starts.
    let day = start + 24 * hour + 5 * MINUTE;
    assert!(due(day, true).is_empty());
    let found = task(&w);
    assert!(found.missed_at.is_some());
    assert_eq!(found.next_at, Some(start + 25 * hour));

    // Asleep for longer than a moment counts the same.
    assert!(due(start + 25 * hour + 11 * MINUTE, false).is_empty());
    assert_eq!(task(&w).missed_at, Some(start + 25 * hour));

    timed::pause(&w.store, &id, true, day).unwrap();
    assert!(due(day + 48 * hour, false).is_empty());
    timed::pause(&w.store, &id, false, day + 48 * hour).unwrap();
    assert_eq!(task(&w).next_at, Some(day + 49 * hour));
}

#[test]
fn it_goes_into_a_new_conversation_or_always_the_same_one() {
    let w = World::new();
    let start = |now| {
        let mut sent = String::new();
        let began = timed::begin(
            &w.store,
            &task(&w),
            now,
            |_| Ok(None),
            |thread| {
                // As the real one does. It must not wait for itself.
                let waiting = queue::list(&w.store.conn(), thread).unwrap();
                assert_eq!(waiting.messages.len(), 1);
                sent = thread.into();
                Ok(())
            },
        );
        assert_eq!(began.unwrap(), Began::Yes);
        sent
    };
    let busy = || {
        let never = |_: &str| -> crate::error::Result<()> { panic!("it started") };
        let began = timed::begin(&w.store, &task(&w), now_ms(), |_| Ok(None), never);
        assert_eq!(began.unwrap(), Began::Busy);
    };
    // Its message was sent, and the run it became ended.
    let ran = |id: &str, thread: &str| {
        w.sql("DELETE FROM waiting_messages");
        w.past(id, thread);
        w.sql(&format!(
            "UPDATE agent_runs SET text = 'Look for old packages.' WHERE id = '{id}'"
        ));
    };
    soon(&w, now_ms(), false);
    let first = start(now_ms());
    let made = threads::get_thread(&w.store, &first).unwrap();
    assert_eq!(
        (made.title.as_str(), made.origin),
        ("Check the packages", Some(Origin::Build))
    );
    let draft: String = w
        .store
        .conn()
        .query_row("SELECT draft FROM threads WHERE id = ?1", [&first], |r| {
            r.get(0)
        })
        .unwrap();
    assert!(draft.contains(r#""mode":"build""#), "it goes on building");
    let waiting = queue::list(&w.store.conn(), &first).unwrap();
    assert_eq!(waiting.messages[0].text, "Look for old packages.");
    assert_eq!(task(&w).last.unwrap().state, "queued");
    busy();
    ran("one", &first);
    let last = task(&w).last.unwrap();
    assert_eq!(
        (last.state.as_str(), last.thread_id),
        ("done", Some(first.clone()))
    );
    let second = start(now_ms());
    assert_ne!(first, second);

    w.sql("DELETE FROM scheduled_tasks; DELETE FROM waiting_messages");
    soon(&w, now_ms(), true);
    let first = start(now_ms());
    ran("two", &first);
    assert_eq!(start(now_ms()), first);
    // Taken back by the person: nothing goes on, so it may start again.
    w.sql("DELETE FROM waiting_messages; DELETE FROM agent_runs");
    assert_eq!(task(&w).last.unwrap().state, "gone");
    w.sql("DELETE FROM threads");
    assert_ne!(start(now_ms()), first, "that conversation is gone");
}

#[test]
fn a_projects_own_defaults_count() {
    let w = World::new();
    let when = When::Every { minutes: 60 };
    let open = Plan {
        place: None,
        ..plan(&w, when, false)
    };
    timed::save(&w.store, &open, now_ms()).unwrap();
    w.sql(&format!(
        "INSERT INTO project_looks (workspace_id, default_place, default_permission)
         VALUES ('{}', 'copy', 'all')",
        w.project
    ));
    timed::begin(&w.store, &task(&w), now_ms(), |_| Ok(None), |_| Ok(())).unwrap();
    let thread = task(&w).last.unwrap().thread_id.unwrap();
    let place = threads::get_thread(&w.store, &thread).unwrap().place;
    assert_eq!(place, Some(WorkPlace::Copy));
    let chosen: String = w
        .store
        .conn()
        .query_row("SELECT options FROM waiting_messages", [], |r| r.get(0))
        .unwrap();
    assert!(chosen.contains(r#""permission":"all""#), "{chosen}");
}

#[test]
fn a_full_limit_or_a_failure_leaves_no_empty_conversation() {
    let w = World::new();
    soon(&w, now_ms(), false);
    let count = || {
        threads::list_threads(&w.store, &w.agents, &w.project)
            .unwrap()
            .len()
    };
    let full = timed::begin(
        &w.store,
        &task(&w),
        now_ms(),
        |_| Ok(Some(77)),
        |_| panic!("it started"),
    );
    assert_eq!(full.unwrap(), Began::Full(77));
    assert_eq!(count(), 0);
    let fails = |_: &str| Err(crate::error::AppError::Invalid("No.".into()));
    assert!(timed::begin(&w.store, &task(&w), now_ms(), |_| Ok(None), fails).is_err());
    assert_eq!(count(), 0);
    w.sql("UPDATE workspaces SET trusted = 0");
    let untrusted = timed::begin(&w.store, &task(&w), now_ms(), |_| Ok(None), |_| Ok(()));
    assert!(untrusted.is_err());
}
