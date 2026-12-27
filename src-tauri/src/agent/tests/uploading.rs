//! Pictures and files that go along with a message, and what a new title is made from.
#![cfg(windows)]
use super::*;
use script::*;

const PNG: &str = "iVBORw0KGgpyZXN0";

fn added(w: &World, name: &str, kind: &str, data: &str) -> ContextAttachment {
    let kept = crate::uploads::keep(&w.store, name, kind, data).unwrap();
    let (id, title, r#type) = (kept.id, name.to_string(), kind.to_string());
    let bytes = kept.bytes as u64;
    if kind.starts_with("image/") {
        ContextAttachment::Image {
            id,
            title,
            r#type,
            bytes,
        }
    } else {
        ContextAttachment::Upload {
            id,
            title,
            r#type,
            bytes,
        }
    }
}

#[test]
fn claude_gets_a_picture_itself_and_may_open_a_file() {
    let w = World::new();
    let t = w.thread();
    let (sent, args) = (w.at("sent"), w.at("args"));
    let node = find_program("node", std::env::var_os("PATH")).expect("Node is installed");
    // Copies a line longer than a variable of `cmd` can hold.
    let copy = "process.stdin.once('data',d=>{require('fs').writeFileSync(process.argv[1],d);process.exit()})";
    let cli = w.script(&[
        &format!("echo %*>\"{}\"", args.display()),
        &format!(
            "\"{}\" -e \"{copy}\" \"{}\"",
            node.display(),
            sent.display()
        ),
        DONE,
    ]);
    let mut req = w.build(&t, Provider::Claude, cli);
    req.message.context = vec![
        added(&w, "shot.png", "image/png", PNG),
        added(&w, "notes.txt", "text/plain", "aGk="),
    ];
    let id = start_build(&w.core, req).unwrap();
    assert_eq!(w.ended(&id).0, "done");
    let frame: Value = serde_json::from_str(&read(&sent)).unwrap();
    let blocks = &frame["message"]["content"];
    assert_eq!(blocks[1]["source"]["data"], PNG);
    assert_eq!(blocks[1]["source"]["media_type"], "image/png");
    let words = blocks[0]["text"].as_str().unwrap();
    assert!(
        words.contains("notes.txt") && words.contains("uploads"),
        "{words}"
    );
    // What is saved is what was sent.
    assert_eq!(threads::prompt_of(&w.store, &id).unwrap(), words);
    // Only the two folders of this message, never all that was ever added.
    assert_eq!(read(&args).matches("--add-dir").count(), 2);
}

#[test]
fn reading_takes_no_new_picture_or_file() {
    let w = World::new();
    let t = w.thread();
    let mut req = w.ask(&t, w.script(&[DONE]));
    req.message.context = vec![added(&w, "shot.png", "image/png", PNG)];
    let why = start_ask(&w.core, req).unwrap_err().to_string();
    assert!(why.contains("Switch to Build"), "{why}");
}

#[test]
fn a_waiting_message_takes_the_conversation_along() {
    let w = World::new();
    let t = w.thread();
    w.past("one", &t);
    w.sql("UPDATE agent_runs SET text='Make a lamp', transcript='[{\"kind\":\"text\",\"text\":\"It shines.\"}]'");
    let told = sending::with_earlier(&w.store, "Brighter", &[], &["one".into()]).unwrap();
    assert!(told.starts_with("Brighter\n"));
    assert!(told.contains("Make a lamp") && told.contains("It shines."));
    let alone = sending::with_earlier(&w.store, "Brighter", &[], &[]).unwrap();
    assert_eq!(alone, "Brighter");
}

const LONG: &str = "Please make the lamp in the hall shine a little brighter at night";

#[test]
fn a_title_comes_from_the_quickest_model_without_tools() {
    let w = World::new();
    let t = w.thread();
    let args = w.at("args");
    let find = |cli: PathBuf| move |_: &str| Ok((Provider::Claude, cli.clone()));
    let good = w.script(&[
        &format!("echo %*>\"{}\"", args.display()),
        INIT,
        &says("\\\"Brighter hall lamp.\\\""),
        DONE,
    ]);
    assert!(quick::retitle(&w.store, &t, find(good.clone())).is_err());
    w.past("one", &t);
    w.store
        .conn()
        .execute("UPDATE agent_runs SET text = ?1, state = 'done'", [LONG])
        .unwrap();
    assert!(!quick::wants_title(&w.store, &t).unwrap());
    threads::rename_thread(&w.store, &t, &threads::auto_title(LONG).unwrap()).unwrap();
    assert!(quick::wants_title(&w.store, &t).unwrap());

    let named = quick::retitle(&w.store, &t, find(good)).unwrap();
    assert_eq!(named.title, "Brighter hall lamp");
    let args = read(&args);
    assert!(
        args.contains("--model haiku") && args.contains("--restricted"),
        "{args}"
    );
    // A title the person or an agent gave is left alone from now on.
    assert!(!quick::wants_title(&w.store, &t).unwrap());

    // One that kept its tools is not believed.
    let armed = INIT.replace("\"tools\":[]", "\"tools\":[\"Bash\"]");
    let bad = w.script(&[&armed, &says("Something else"), DONE]);
    assert!(quick::retitle(&w.store, &t, find(bad)).is_err());
    let left = threads::get_thread(&w.store, &t).unwrap().title;
    assert_eq!(left, "Brighter hall lamp");
    // Nothing of it stays behind.
    let rest = fs::read_dir(w.store.1.join("ask")).unwrap().count();
    assert_eq!(rest, 0);
}
