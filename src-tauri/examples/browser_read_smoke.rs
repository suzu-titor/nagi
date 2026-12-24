//! Offline WebView2 end-to-end check for browser_read, browser_reveal, and
//! resize scroll anchoring. Keeps its window off-screen without taking focus
//! and uses a disposable data directory.
use nagi_lib::{browser::*, store::Store, workspace::*};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::{mpsc, Arc, Mutex},
    thread,
    time::Duration,
};
use tauri::{window::WindowBuilder, AppHandle, Manager, Webview};

const IFRAME_PAGE: &str = "<!doctype html><title>Frame</title><p>IFRAME_SECRET_TEXT</p>";

const SECOND_PAGE: &str = r#"<!doctype html>
<title>Second tab</title>
<main>
  <h1>Second tab heading</h1>
  <p>Unique content belonging only to the second tab.</p>
</main>"#;

const PLAIN_TEXT: &str = "Just plain text, not an HTML document.";

const EMPTY_PAGE: &str = "<!doctype html><title>Empty</title><div style='display:none'>Hidden only</div>";

const ARTICLE_PAGE: &str = r#"<!doctype html>
<title>Harbour notes</title>
<style>
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
  .spacer { height: 1400px; }
</style>
<nav><a href="/home">NAV_SKIPPED_TEXT</a></nav>
<main>
  <article>
    <h1>Harbour guide</h1>
    <p id="lead">Visible lead paragraph with <a href="https://secret.invalid/private">a link</a>.</p>
    <div>Bare div text counts as a paragraph.</div>
    <ul>
      <li>First item</li>
      <li>Second item</li>
    </ul>
    <blockquote><p>Quoted sentence here.</p></blockquote>
    <pre><code>line one
  indented two</code></pre>
    <table>
      <tr><th>Port</th><th>Tide</th></tr>
      <tr><td>North</td><td>High</td></tr>
    </table>
    <div id="shadow-host"></div>

    <p style="display:none">DISPLAY_NONE_SECRET</p>
    <p style="visibility:hidden">VISIBILITY_HIDDEN_SECRET</p>
    <p style="opacity:0">OPACITY_ZERO_SECRET</p>
    <p hidden>ATTR_HIDDEN_SECRET</p>
    <p aria-hidden="true">ARIA_HIDDEN_SECRET</p>
    <p class="sr-only">CLIPPED_HIDDEN_SECRET</p>
    <details>
      <summary>Visible summary</summary>
      <p>CLOSED_DETAILS_SECRET</p>
    </details>
    <script>const SCRIPT_SECRET = "SCRIPT_BODY_SECRET";</script>
    <style>.unused::after { content: "STYLE_BODY_SECRET"; }</style>
    <noscript>NOSCRIPT_SECRET</noscript>
    <template><p>TEMPLATE_SECRET</p></template>

    <input id="inp" type="text" value="INPUT_VALUE_SECRET">
    <textarea id="ta">TEXTAREA_VALUE_SECRET</textarea>
    <select><option selected>OPTION_VALUE_SECRET</option></select>
    <button>BUTTON_LABEL_SECRET</button>
    <div id="editable" contenteditable="true">EDITABLE_VALUE_SECRET</div>
    <iframe src="/frame"></iframe>

    <div class="spacer"></div>
    <p id="reveal-target">Here is a <em>passage <strong>split</strong></em>   across
      <a href="/x">inline <span>elements</span></a> for reveal.</p>
  </article>
</main>
<script>
  const host = document.getElementById('shadow-host');
  const sr = host.attachShadow({ mode: 'open' });
  sr.innerHTML = '<p>Open shadow paragraph.</p>';
</script>"#;

const PUSH_RACE_PAGE: &str = r#"<!doctype html>
<title>Push race</title>
<main>
  <p id="trigger">Before push state</p>
  <p>Second paragraph</p>
</main>
<script>
  const el = document.getElementById('trigger');
  el.checkVisibility = function() {
    if (!window.__pushed) {
      window.__pushed = true;
      history.pushState({}, '', '/pushed-during-read');
    }
    return true;
  };
</script>"#;

const NAV_RACE_PAGE: &str = r#"<!doctype html>
<title>Nav race</title>
<main>
  <p id="trigger">Before navigation</p>
  <p>Second paragraph</p>
</main>
<script>
  const el = document.getElementById('trigger');
  el.checkVisibility = function() {
    if (!window.__naved) {
      window.__naved = true;
      try {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', '/start-nav', false);
        xhr.send();
      } catch {}
    }
    return true;
  };
</script>"#;

fn build_anchor_page() -> String {
    let mut html = String::from(
        "<!doctype html><title>Anchor page</title><style>body{margin:0;padding:16px;font:18px/1.6 sans-serif;}p{margin:0 0 16px 0;}</style><main>",
    );
    for i in 0..45 {
        html.push_str(&format!(
            "<p id=\"p{i}\">Paragraph {i} contains enough words to wrap across several lines when the viewport becomes much narrower than it was before resizing the pane in Nagi.</p>"
        ));
    }
    html.push_str("</main>");
    html
}

struct ServerHooks {
    nav_started_tx: Mutex<Option<mpsc::Sender<()>>>,
    nav_release_rx: Mutex<Option<mpsc::Receiver<()>>>,
}

fn start_server(hooks: Arc<ServerHooks>) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let anchor_page = Arc::new(build_anchor_page());
    thread::spawn(move || {
        for mut socket in listener.incoming().flatten() {
            let hooks = hooks.clone();
            let anchor_page = anchor_page.clone();
            thread::spawn(move || {
                let mut buf = [0; 4096];
                let _ = socket.set_read_timeout(Some(Duration::from_secs(5)));
                let Ok(n) = socket.read(&mut buf) else { return };
                let req = String::from_utf8_lossy(&buf[..n]);
                let path = req
                    .lines()
                    .next()
                    .and_then(|l| l.split_whitespace().nth(1))
                    .unwrap_or("/");
                let path = path.split('?').next().unwrap_or("/");

                if path == "/start-nav" {
                    if let Some(tx) = hooks.nav_started_tx.lock().unwrap().take() {
                        let _ = tx.send(());
                    }
                    if let Some(rx) = hooks.nav_release_rx.lock().unwrap().take() {
                        let _ = rx.recv_timeout(Duration::from_secs(2));
                    }
                    let body = "ok";
                    let _ = write!(
                        socket,
                        "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    return;
                }

                let (ctype, body): (&str, &str) = match path {
                    "/frame" => ("text/html; charset=utf-8", IFRAME_PAGE),
                    "/second" => ("text/html; charset=utf-8", SECOND_PAGE),
                    "/plain" => ("text/plain; charset=utf-8", PLAIN_TEXT),
                    "/empty" => ("text/html; charset=utf-8", EMPTY_PAGE),
                    "/push-race" => ("text/html; charset=utf-8", PUSH_RACE_PAGE),
                    "/nav-race" => ("text/html; charset=utf-8", NAV_RACE_PAGE),
                    "/anchor" => ("text/html; charset=utf-8", anchor_page.as_str()),
                    _ => ("text/html; charset=utf-8", ARTICLE_PAGE),
                };
                let _ = write!(
                    socket,
                    "HTTP/1.1 200 OK\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
            });
        }
    });
    port
}

fn eval(w: &Webview, js: &str) -> Value {
    let (tx, rx) = mpsc::channel();
    w.eval_with_callback(js, move |s| {
        let _ = tx.send(s);
    })
    .unwrap();
    serde_json::from_str(
        &rx.recv_timeout(Duration::from_secs(6))
            .unwrap_or_else(|_| panic!("Script timed out: {js}")),
    )
    .unwrap_or(Value::Null)
}

fn wait(w: &Webview, js: &str) -> bool {
    (0..80).any(|_| {
        thread::sleep(Duration::from_millis(80));
        eval(w, js) == true
    })
}

fn run(app: AppHandle, port: u16, hooks: Arc<ServerHooks>) -> nagi_lib::error::Result<bool> {
    let store = app.state::<Store>();
    let workspace = workspace_open_folder(store.clone(), store.1.to_string_lossy().into_owned())?;
    workspace_touch(app.clone(), store.clone(), workspace.id.clone())?;
    let ws = workspace.id.clone();

    let mut checks = serde_json::Map::new();
    let mut put = |name: &str, ok: bool| {
        checks.insert(name.to_string(), json!(ok));
    };

    let bounds = Bounds {
        x: 0.,
        y: 0.,
        width: 720.,
        height: 460.,
    };

    // 1. Lazy tab (not live) must fail with unavailable without waking it.
    let lazy_tab = tab_create(
        store.clone(),
        ws.clone(),
        format!("http://127.0.0.1:{port}/article"),
        None,
    )?;
    let lazy_err = browser_read(app.clone(), ws.clone(), lazy_tab.id.clone(), ReadScope::Page);
    put(
        "lazy_tab_unavailable",
        matches!(lazy_err, Err(ref e) if e.code() == "unavailable")
            && app.get_webview(&format!("tab-{}", lazy_tab.id)).is_none(),
    );

    // 2. Load main article page and check extraction, omissions, and URL cleaning.
    let article_url = format!("http://127.0.0.1:{port}/article?token=secret&keep=1#frag");
    let t1 = tab_create(store.clone(), ws.clone(), article_url, None)?;
    browser_show(app.clone(), t1.id.clone(), bounds)?;
    let w1 = app.get_webview(&format!("tab-{}", t1.id)).unwrap();
    let loaded1 = wait(
        &w1,
        "document.title === 'Harbour notes' && document.readyState === 'complete'",
    );
    put("article_loaded", loaded1);

    let cap1 = browser_read(app.clone(), ws.clone(), t1.id.clone(), ReadScope::Page)?.unwrap();
    let joined: String = cap1
        .blocks
        .iter()
        .map(|b| b.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");

    let forbidden = [
        "NAV_SKIPPED_TEXT",
        "DISPLAY_NONE_SECRET",
        "VISIBILITY_HIDDEN_SECRET",
        "OPACITY_ZERO_SECRET",
        "ATTR_HIDDEN_SECRET",
        "ARIA_HIDDEN_SECRET",
        "CLIPPED_HIDDEN_SECRET",
        "CLOSED_DETAILS_SECRET",
        "SCRIPT_BODY_SECRET",
        "STYLE_BODY_SECRET",
        "NOSCRIPT_SECRET",
        "TEMPLATE_SECRET",
        "INPUT_VALUE_SECRET",
        "TEXTAREA_VALUE_SECRET",
        "OPTION_VALUE_SECRET",
        "BUTTON_LABEL_SECRET",
        "EDITABLE_VALUE_SECRET",
        "IFRAME_SECRET_TEXT",
        "https://secret.invalid/private",
    ];
    put(
        "hidden_forms_scripts_iframes_absent",
        forbidden.iter().all(|s| !joined.contains(s)),
    );
    put(
        "omitted_counts_recorded",
        cap1.omitted.fields >= 5 && cap1.omitted.frames >= 1 && !cap1.omitted.truncated,
    );
    put(
        "blocks_structure_and_shadow",
        cap1.blocks
            .iter()
            .any(|b| b.kind == BlockKind::Heading && b.level == Some(1) && b.text == "Harbour guide")
            && cap1
                .blocks
                .iter()
                .any(|b| b.kind == BlockKind::Paragraph && b.text.contains("Bare div text"))
            && cap1
                .blocks
                .iter()
                .any(|b| b.kind == BlockKind::List && b.text.contains("- First item\n- Second item"))
            && cap1
                .blocks
                .iter()
                .any(|b| b.kind == BlockKind::Quote && b.text.contains("Quoted sentence here."))
            && cap1
                .blocks
                .iter()
                .any(|b| b.kind == BlockKind::Code && b.text == "line one\n  indented two")
            && cap1
                .blocks
                .iter()
                .any(|b| b.kind == BlockKind::Table && b.text.contains("Port | Tide\nNorth | High"))
            && cap1
                .blocks
                .iter()
                .any(|b| b.text.contains("Open shadow paragraph."))
            && cap1.blocks.iter().any(|b| b.text.contains("Visible summary"))
            && cap1.source.url == format!("http://127.0.0.1:{port}/article?keep=1")
            && cap1.source.title == "Harbour notes"
            && cap1.blocks[0].id == "p1",
    );

    // 3. Selection scope: empty -> None, inside form control -> None, real selection -> cut blocks.
    eval(&w1, "getSelection().removeAllRanges(); true");
    put(
        "empty_selection_none",
        browser_read(app.clone(), ws.clone(), t1.id.clone(), ReadScope::Selection)?.is_none(),
    );
    eval(
        &w1,
        "const ed = document.getElementById('editable'); const r = document.createRange(); r.selectNodeContents(ed); const s = getSelection(); s.removeAllRanges(); s.addRange(r); true",
    );
    put(
        "form_selection_ignored",
        browser_read(app.clone(), ws.clone(), t1.id.clone(), ReadScope::Selection)?.is_none(),
    );
    eval(
        &w1,
        "const h = document.querySelector('h1').firstChild; const p = document.getElementById('lead').firstChild; const r = document.createRange(); r.setStart(h, 8); r.setEnd(p, 7); const s = getSelection(); s.removeAllRanges(); s.addRange(r); true",
    );
    let sel_cap =
        browser_read(app.clone(), ws.clone(), t1.id.clone(), ReadScope::Selection)?.unwrap();
    put(
        "selection_cuts_blocks",
        sel_cap.scope == ReadScope::Selection
            && sel_cap.blocks.len() == 2
            && sel_cap.blocks[0].kind == BlockKind::Heading
            && sel_cap.blocks[0].level == Some(1)
            && sel_cap.blocks[0].text == "guide"
            && sel_cap.blocks[1].kind == BlockKind::Paragraph
            && sel_cap.blocks[1].text == "Visible",
    );
    eval(&w1, "getSelection().removeAllRanges(); true");

    // 4. Two tabs are never mixed up (including reading a hidden live tab).
    let t2 = tab_create(
        store.clone(),
        ws.clone(),
        format!("http://127.0.0.1:{port}/second"),
        None,
    )?;
    browser_hide(app.clone(), t1.id.clone())?;
    browser_show(app.clone(), t2.id.clone(), bounds)?;
    let w2 = app.get_webview(&format!("tab-{}", t2.id)).unwrap();
    wait(
        &w2,
        "document.title === 'Second tab' && document.readyState === 'complete'",
    );
    let cap_a = browser_read(app.clone(), ws.clone(), t1.id.clone(), ReadScope::Page)?.unwrap();
    let cap_b = browser_read(app.clone(), ws.clone(), t2.id.clone(), ReadScope::Page)?.unwrap();
    put(
        "two_tabs_not_mixed",
        cap_a.tab_id == t1.id
            && cap_b.tab_id == t2.id
            && cap_a.source.title == "Harbour notes"
            && cap_b.source.title == "Second tab"
            && cap_a.blocks.iter().any(|b| b.text == "Harbour guide")
            && !cap_a.blocks.iter().any(|b| b.text.contains("second tab"))
            && cap_b.blocks.iter().any(|b| b.text.contains("second tab"))
            && !cap_b.blocks.iter().any(|b| b.text == "Harbour guide"),
    );

    // 5. Reveal passage split across inline tags, then reports changed after removal.
    browser_hide(app.clone(), t2.id.clone())?;
    browser_show(app.clone(), t1.id.clone(), bounds)?;
    wait(&w1, "!document.hidden");
    let before_html = eval(&w1, "document.getElementById('reveal-target').innerHTML");
    let rev_shown = browser_reveal(
        app.clone(),
        ws.clone(),
        Some(t1.id.clone()),
        format!("http://127.0.0.1:{port}/article?keep=1&utm_source=test"),
        "passage split across inline elements".into(),
    )?;
    let after_html = eval(&w1, "document.getElementById('reveal-target').innerHTML");
    let has_highlight = eval(
        &w1,
        "typeof CSS !== 'undefined' && !!CSS.highlights && CSS.highlights.has('nagi-passage')",
    ) == true;
    let scrolled_down = wait(&w1, "window.scrollY > 500");
    put(
        "reveal_shown_across_inline_no_dom_change",
        rev_shown.status == RevealStatus::Shown
            && rev_shown.tab_id.as_deref() == Some(t1.id.as_str())
            && before_html == after_html
            && has_highlight
            && scrolled_down,
    );

    eval(
        &w1,
        "document.getElementById('reveal-target').remove(); true",
    );
    let rev_changed = browser_reveal(
        app.clone(),
        ws.clone(),
        Some(t1.id.clone()),
        format!("http://127.0.0.1:{port}/article?keep=1"),
        "passage split across inline elements".into(),
    )?;
    let highlight_cleared = eval(
        &w1,
        "typeof CSS === 'undefined' || !CSS.highlights || !CSS.highlights.has('nagi-passage')",
    ) == true;
    put(
        "reveal_changed_after_removal",
        rev_changed.status == RevealStatus::Changed
            && rev_changed.tab_id.as_deref() == Some(t1.id.as_str())
            && highlight_cleared,
    );

    let rev_missing = browser_reveal(
        app.clone(),
        ws.clone(),
        None,
        format!("http://127.0.0.1:{port}/not-open"),
        "anything".into(),
    )?;
    put(
        "reveal_not_open",
        rev_missing.status == RevealStatus::NotOpen && rev_missing.tab_id.is_none(),
    );

    // 6. Non-HTML and empty pages return unreadable.
    browser_navigate(
        app.clone(),
        t2.id.clone(),
        format!("http://127.0.0.1:{port}/plain"),
    )?;
    wait(&w2, "document.contentType === 'text/plain'");
    let plain_err = browser_read(app.clone(), ws.clone(), t2.id.clone(), ReadScope::Page);
    browser_navigate(
        app.clone(),
        t2.id.clone(),
        format!("http://127.0.0.1:{port}/empty"),
    )?;
    wait(&w2, "document.title === 'Empty'");
    let empty_err = browser_read(app.clone(), ws.clone(), t2.id.clone(), ReadScope::Page);
    put(
        "unreadable_non_html_and_empty",
        matches!(plain_err, Err(ref e) if e.code() == "unreadable")
            && matches!(empty_err, Err(ref e) if e.code() == "unreadable"),
    );

    // 7. pushState during a read counts as a change and rejects with page_changed.
    browser_navigate(
        app.clone(),
        t2.id.clone(),
        format!("http://127.0.0.1:{port}/push-race"),
    )?;
    wait(
        &w2,
        "document.title === 'Push race' && document.readyState === 'complete'",
    );
    let push_err = browser_read(app.clone(), ws.clone(), t2.id.clone(), ReadScope::Page);
    put(
        "pushstate_during_read_rejected",
        matches!(push_err, Err(ref e) if e.code() == "page_changed"),
    );

    // 8. Navigation during a read is rejected with page_changed.
    browser_navigate(
        app.clone(),
        t2.id.clone(),
        format!("http://127.0.0.1:{port}/nav-race"),
    )?;
    wait(
        &w2,
        "document.title === 'Nav race' && document.readyState === 'complete'",
    );
    let (started_tx, started_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    *hooks.nav_started_tx.lock().unwrap() = Some(started_tx);
    *hooks.nav_release_rx.lock().unwrap() = Some(release_rx);
    let nav_app = app.clone();
    let nav_id = t2.id.clone();
    let nav_driver = thread::spawn(move || {
        if started_rx.recv_timeout(Duration::from_secs(3)).is_ok() {
            let _ = browser_navigate(
                nav_app,
                nav_id,
                format!("http://127.0.0.1:{port}/second"),
            );
            thread::sleep(Duration::from_millis(120));
        }
        let _ = release_tx.send(());
    });
    let nav_err = browser_read(app.clone(), ws.clone(), t2.id.clone(), ReadScope::Page);
    let _ = nav_driver.join();
    put(
        "navigation_during_read_rejected",
        matches!(nav_err, Err(ref e) if e.code() == "page_changed"),
    );

    // 9. Reading-position anchor survives a width change.
    browser_navigate(
        app.clone(),
        t1.id.clone(),
        format!("http://127.0.0.1:{port}/anchor"),
    )?;
    wait(
        &w1,
        "document.title === 'Anchor page' && document.readyState === 'complete'",
    );
    eval(
        &w1,
        "const el = document.getElementById('p20'); window.scrollTo(0, el.offsetTop - 40); true",
    );
    thread::sleep(Duration::from_millis(250));
    let before_top = eval(&w1, "document.getElementById('p20').getBoundingClientRect().top")
        .as_f64()
        .unwrap_or(9999.0);
    let before_scroll = eval(&w1, "window.scrollY").as_f64().unwrap_or(0.0);

    browser_set_bounds(
        app.clone(),
        t1.id.clone(),
        Bounds {
            width: 340.,
            ..bounds
        },
    )?;
    let resized = wait(&w1, "Math.abs(innerWidth - 340) <= 2");
    thread::sleep(Duration::from_millis(250));
    let after_top = eval(&w1, "document.getElementById('p20').getBoundingClientRect().top")
        .as_f64()
        .unwrap_or(9999.0);
    let after_scroll = eval(&w1, "window.scrollY").as_f64().unwrap_or(0.0);
    put(
        "anchor_survives_width_change",
        resized
            && (after_top - before_top).abs() < 20.0
            && after_scroll > before_scroll + 100.0,
    );

    tab_close(app.clone(), store.clone(), t1.id)?;
    tab_close(app.clone(), store.clone(), t2.id)?;
    tab_close(app.clone(), store.clone(), lazy_tab.id)?;

    let ok = checks.values().all(|v| v == true);
    println!(
        "{}",
        json!({
            "checks": checks,
            "anchor": {
                "beforeTop": before_top,
                "afterTop": after_top,
                "beforeScrollY": before_scroll,
                "afterScrollY": after_scroll
            },
            "passed": ok
        })
    );
    Ok(ok)
}

fn main() {
    thread::spawn(|| {
        thread::sleep(Duration::from_secs(60));
        println!("{}", json!({"timeout": true}));
        std::process::exit(1);
    });
    std::env::set_var(
        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
        "--no-proxy-server --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows",
    );
    let data = tempfile::tempdir().unwrap();
    let hooks = Arc::new(ServerHooks {
        nav_started_tx: Mutex::new(None),
        nav_release_rx: Mutex::new(None),
    });
    let port = start_server(hooks.clone());
    let store = Store::open(&data.path().join("test.db")).unwrap();

    tauri::Builder::default()
        .manage(store)
        .manage(Browser::default())
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            WindowBuilder::new(app, "main")
                .title("Nagi read check")
                .position(-6000.0, 100.0)
                .focused(false)
                .inner_size(800., 500.)
                .build()?;
            let handle = app.handle().clone();
            let hooks = hooks.clone();
            thread::spawn(move || {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    run(handle.clone(), port, hooks)
                }));
                let ok = matches!(result, Ok(Ok(true)));
                if !ok {
                    eprintln!("{result:?}");
                    println!("{}", json!({"passed": false}));
                }
                handle.exit(if ok { 0 } else { 1 });
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("run");
}
