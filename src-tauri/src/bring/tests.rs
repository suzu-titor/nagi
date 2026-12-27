use super::*;

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn browser_home(homes: &Homes, id: &str) -> PathBuf {
    let known = BROWSERS.iter().find(|b| b.id == id).unwrap();
    let root = match known.root {
        Root::Local => &homes.local,
        Root::Roaming => &homes.roaming,
    };
    root.join(known.path)
}

/// A computer with Chrome and Firefox on it, both of them made up.
fn homes(dir: &Path) -> Homes {
    let homes = Homes {
        local: dir.join("Local"),
        roaming: dir.join("Roaming"),
    };
    let chrome = browser_home(&homes, "chrome");
    write(
        &chrome.join("Local State"),
        r#"{"profile":{"info_cache":{"Default":{"name":"Mina"},"Profile 1":{"name":"Work"}}}}"#,
    );
    // 2026-01-01 in Chrome's count.
    write(
        &chrome.join("Default").join("Bookmarks"),
        r#"{"roots":{"bookmark_bar":{"type":"folder","name":"Bookmarks bar","children":[
            {"type":"url","name":"Tide tables","url":"https://tides.example/","date_added":"13411699200000000"},
            {"type":"folder","name":"Kitchen","children":[
              {"type":"folder","name":"Soups","children":[{"type":"url","name":"Miso","url":"https://soup.example/miso","date_added":"0"}]}]},
            {"type":"url","name":"Trick","url":"javascript:alert(1)","date_added":"0"},
            {"type":"url","name":"Settings","url":"chrome://settings","date_added":"0"}]},
          "other":{"type":"folder","name":"Other","children":[
            {"type":"url","name":"Again","url":"https://tides.example/","date_added":"0"}]}}}"#,
    );
    let history = Connection::open(chrome.join("Default").join("History")).unwrap();
    history
        .execute_batch(
            "CREATE TABLE urls(id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, last_visit_time INTEGER, hidden INTEGER);
             INSERT INTO urls VALUES
              (1,'https://harbour.example/?token=secret','Harbour',7,13411699200000000,0),
              (2,'https://old.example/','Old',1,1000,0),
              (3,'https://hidden.example/','Hidden',1,13411699200000000,1),
              (4,'chrome://newtab','New tab',9,13411699200000000,0);",
        )
        .unwrap();
    let firefox = browser_home(&homes, "firefox");
    write(
        &firefox.join("profiles.ini"),
        "[Install1]\nDefault=Profiles/ab.default\n\n[Profile0]\nName=default\nIsRelative=1\nPath=Profiles/ab.default\n\n[Profile1]\nName=gone\nIsRelative=1\nPath=Profiles/zz\n",
    );
    fs::create_dir_all(firefox.join("Profiles").join("ab.default")).unwrap();
    let places = Connection::open(
        firefox
            .join("Profiles")
            .join("ab.default")
            .join("places.sqlite"),
    )
    .unwrap();
    places
        .execute_batch(
            "CREATE TABLE moz_places(id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, hidden INTEGER, last_visit_date INTEGER);
             CREATE TABLE moz_bookmarks(id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, position INTEGER, title TEXT, dateAdded INTEGER, guid TEXT);
             INSERT INTO moz_places VALUES(1,'https://moss.example/','Moss',3,0,1767225600000000),(2,'https://soup.example/miso','Miso again',1,0,NULL);
             INSERT INTO moz_bookmarks VALUES
              (1,2,NULL,0,0,'','0','root________'),(2,2,NULL,1,0,'menu',0,'menu________'),(3,2,NULL,1,1,'toolbar',0,'toolbar_____'),
              (4,2,NULL,1,2,'tags',0,'tags________'),(5,2,NULL,3,0,'Garden',0,'aaaaaaaaaaaa'),(6,2,NULL,4,0,'green',0,'bbbbbbbbbbbb'),
              (7,1,1,5,0,NULL,1767225600000000,'cccccccccccc'),(8,1,1,6,0,NULL,0,'dddddddddddd'),(9,1,2,2,0,'Miso',0,'eeeeeeeeeeee');",
        )
        .unwrap();
    homes
}

fn kept(store: &Store) -> Vec<(String, String)> {
    let conn = store.conn();
    let mut ask = conn
        .prepare("SELECT url, folder FROM bookmarks ORDER BY url")
        .unwrap();
    let rows = ask.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    rows.map(|r| r.unwrap()).collect()
}

#[test]
fn finds_profiles_by_the_names_their_owners_gave_them() {
    let dir = tempfile::tempdir().unwrap();
    let all = look(&homes(dir.path()));
    let ids: Vec<_> = all.iter().map(|f| (f.id(), f.name.clone())).collect();
    assert_eq!(
        ids,
        [
            ("chrome:Default".into(), "Mina".into()),
            ("firefox:Profiles/ab.default".into(), "default".into())
        ]
    );
}

#[test]
fn brings_folders_and_dates_and_each_page_once() {
    let dir = tempfile::tempdir().unwrap();
    let all = look(&homes(dir.path()));
    let store = Store::in_memory().unwrap();
    let mut done = Brought::default();
    for found in &all {
        done += keep(&store, found.known.name, found.marks().unwrap(), Vec::new()).unwrap();
    }
    assert_eq!((done.bookmarks, done.known), (3, 2));
    assert_eq!(
        kept(&store),
        [
            ("https://moss.example/".to_owned(), "Garden".to_owned()),
            (
                "https://soup.example/miso".into(),
                "Kitchen\u{1f}Soups".into()
            ),
            // On the bar itself, so in a folder named after where it came from.
            ("https://tides.example/".into(), "Chrome".into()),
        ]
    );
    let made: i64 = store
        .conn()
        .query_row(
            "SELECT created_at FROM bookmarks WHERE url='https://tides.example/'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(made, 1_767_225_600_000);
    let again = keep(&store, "Chrome", all[0].marks().unwrap(), Vec::new()).unwrap();
    assert_eq!((again.bookmarks, again.known), (0, 3), "twice is once");
}

#[test]
fn brings_the_history_that_is_young_enough_without_what_is_secret_in_it() {
    let dir = tempfile::tempdir().unwrap();
    let all = look(&homes(dir.path()));
    let store = Store::in_memory().unwrap();
    crate::history::record_visit(&store, "https://moss.example/", "My moss", 5).unwrap();
    for found in &all {
        let visits = found.visits(1_700_000_000_000).unwrap();
        keep(&store, found.known.name, Vec::new(), visits).unwrap();
    }
    let page = crate::history::list(&store, None, None, None, None, None).unwrap();
    let mut seen: Vec<_> = page
        .entries
        .iter()
        .map(|e| (e.url.as_str(), e.title.as_str(), e.visit_count))
        .collect();
    seen.sort();
    assert_eq!(seen.len(), 2, "{seen:?}");
    assert!(seen[0].0.starts_with("https://harbour.example/") && !seen[0].0.contains("secret"));
    assert_eq!(seen[0].2, 7);
    assert_eq!(seen[1], ("https://moss.example/", "My moss", 3));
}

#[test]
fn a_browser_that_is_open_can_still_be_read() {
    let dir = tempfile::tempdir().unwrap();
    let homes = homes(dir.path());
    let places = browser_home(&homes, "firefox")
        .join("Profiles")
        .join("ab.default")
        .join("places.sqlite");
    let open = Connection::open(&places).unwrap();
    open.execute_batch("PRAGMA journal_mode=WAL; PRAGMA locking_mode=EXCLUSIVE; BEGIN IMMEDIATE; UPDATE moz_places SET title='Moss garden' WHERE id=1; COMMIT; BEGIN EXCLUSIVE;")
        .unwrap();
    let marks = look(&homes)[1].marks().unwrap();
    assert!(marks.iter().any(|m| m.title == "Moss garden"), "{marks:?}");
}

#[test]
fn reads_the_page_that_browsers_write() {
    let marks = page::marks(
        "<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<TITLE>Bookmarks</TITLE><H1>Bookmarks</H1>\n<DL><p>\n\
         <DT><H3 ADD_DATE=\"1\" PERSONAL_TOOLBAR_FOLDER=\"true\">Bar</H3>\n<DL><p>\n\
         <DT><A HREF=\"https://a.example/?x=1&amp;y=2\" ADD_DATE=\"1767225600\" ICON=\"data:x\">Bread &amp; butter &#8212; ok</A>\n\
         <DT><H3>Sea &lt;3</H3>\n<DL><p><DT><A HREF=\"https://b.example/\">B</A></DL><p>\n</DL><p>\n\
         <DT><A HREF=\"place:sort=8\">Recent</A>\n<DT><A HREF=\"https://c.example/\">& &bogus; C</A></DL>",
    );
    let read: Vec<_> = marks
        .iter()
        .map(|m| {
            (
                m.url.as_str(),
                m.title.as_str(),
                m.folder.join("/"),
                m.made_at,
            )
        })
        .collect();
    assert_eq!(
        read,
        [
            (
                "https://a.example/?x=1&y=2",
                "Bread & butter — ok",
                String::new(),
                1_767_225_600_000
            ),
            ("https://b.example/", "B", "Sea <3".into(), 0),
            ("https://c.example/", "& &bogus; C", String::new(), 0),
        ]
    );
    assert!(page::marks("<a href=\"https://x").is_empty());
}

#[test]
fn a_file_without_bookmarks_says_so() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::in_memory().unwrap();
    let file = dir.path().join("letter.html");
    fs::write(&file, "<p>Dear Mina</p>").unwrap();
    let said = from_file(&store, &file).unwrap_err().to_string();
    assert!(said.contains("no bookmarks"), "{said}");
}
