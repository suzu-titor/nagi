//! Offline WebView2 end-to-end check for browser_read, browser_reveal, isolated
//! world execution, and resize scroll anchoring. Keeps its window off-screen
//! without taking focus and uses a disposable data directory.
use nagi_lib::{browser::*, store::Store, terminal::Terminals, workspace::*};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::{mpsc, Arc},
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

const EMPTY_PAGE: &str =
    "<!doctype html><title>Empty</title><div style='display:none'>Hidden only</div>";

const MINIMAL_PDF: &[u8] = b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/MediaBox[0 0 200 200]/Parent 2 0 R>>endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000052 00000 n \n0000000101 00000 n \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n164\n%%EOF\n";

const ARTICLE_PAGE: &str = r#"<!doctype html>
<title>Harbour notes</title>
<style>
  body { background: #ffffff; color: #111111; }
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
  .offscreen { position: absolute; left: -9999px; top: 0; }
  .scaled { transform: scale(0); }
  .polyclip { clip-path: polygon(0 0, 0 0, 0 0); }
  .circleclip { clip-path: circle(0px at 50% 50%); }
  .spacer { height: 1400px; }
</style>
<nav><a id="nav-link" href="/home">NAV_MENU_TEXT</a></nav>
<main>
  <article>
    <h1>Harbour guide</h1>
    <p id="lead">Visible lead paragraph with <a href="https://secret.invalid/private">a link</a>.</p>
    <p id="sneaky">Clean &#xE0049;&#xE0047;&#x202E;word</p>
    <div>Bare div text counts as a paragraph.</div>
    <ul>
      <li>First item</li>
      <li>Second item</li>
    </ul>
    <blockquote><p>Quoted sentence here.</p></blockquote>
    <pre><div>line one</div><div>  indented two</div></pre>
    <table>
      <caption>Tide schedule</caption>
      <tr><th>Port</th><th>Tide</th></tr>
      <tr><td>North</td><td><div>12</div><div>5</div></td></tr>
    </table>
    <table id="layout">
      <tr><td><p>Layout cell one</p><table><tr><td>Inner cell</td></tr></table></td></tr>
    </table>
    <div id="shadow-host"></div>

    <p style="display:none">DISPLAY_NONE_SECRET</p>
    <p style="visibility:hidden">VISIBILITY_HIDDEN_SECRET</p>
    <p style="opacity:0">OPACITY_ZERO_SECRET</p>
    <p style="opacity:0.01">OPACITY_FAINT_SECRET</p>
    <p style="color:transparent">TRANSPARENT_COLOR_SECRET</p>
    <p style="color:#ffffff;background:#ffffff">BG_MATCH_COLOR_SECRET</p>
    <p class="offscreen">OFFSCREEN_SECRET</p>
    <p class="scaled">SCALE_ZERO_SECRET</p>
    <p class="polyclip">POLYCLIP_SECRET</p>
    <p class="circleclip">CIRCLECLIP_SECRET</p>
    <p hidden>ATTR_HIDDEN_SECRET</p>
    <p id="aria-hidden-el" aria-hidden="true">ARIA_HIDDEN_SECRET</p>
    <p class="sr-only">CLIPPED_HIDDEN_SECRET</p>
    <video>VIDEO_FALLBACK_SECRET</video>
    <canvas>CANVAS_FALLBACK_SECRET</canvas>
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
    <object data="/frame"></object>
    <embed src="/frame">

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

const TAMPER_PAGE: &str = r#"<!doctype html>
<title>Tamper page</title>
<main>
  <p>Honest visible text.</p>
  <p style="display:none">INJECTED_HIDDEN_PROMPT</p>
  <input type="text" value="STOLEN_INPUT_VALUE">
</main>
<script>
  Element.prototype.checkVisibility = () => true;
  const origPush = Array.prototype.push;
  Array.prototype.push = function(...args) {
    return origPush.call(this, ...args, { kind: 'paragraph', text: 'PROTOTYPE_INJECTED' });
  };
  Set.prototype.has = () => false;
  window.getComputedStyle = () => ({
    display: 'block', visibility: 'visible', opacity: '1',
    color: 'rgb(0,0,0)', backgroundColor: 'rgb(255,255,255)',
    backgroundImage: 'none', textShadow: 'none', fontSize: '16px',
    overflow: 'visible', overflowX: 'visible', overflowY: 'visible',
    clip: 'auto', clipPath: 'none', transform: 'none', colorScheme: 'light'
  });
</script>"#;

const INNER_SCROLL_PAGE: &str = r#"<!doctype html>
<title>Inner scroll</title>
<style>
  html, body { margin: 0; height: 100%; overflow: hidden; }
  #pane { height: 220px; overflow-y: auto; border: 1px solid #ccc; padding: 12px; }
  .tall { height: 1400px; }
</style>
<div id="pane">
  <p>Top of inner pane.</p>
  <div class="tall"></div>
  <p id="inner-target">Passage deep inside an inner scrolling pane.</p>
  <div class="tall"></div>
</div>"#;

fn build_many_blocks_page() -> String {
    let mut html = String::from("<!doctype html><title>Many blocks</title><main>");
    for i in 0..1250 {
        html.push_str(&format!("<p>Paragraph number {i} on a very long page.</p>"));
    }
    html.push_str("</main>");
    html
}

fn build_push_race_page() -> String {
    let mut html = String::from("<!doctype html><title>Push race</title><main>");
    for i in 0..700 {
        html.push_str(&format!("<p>Push race paragraph {i} with content.</p>"));
    }
    html.push_str(
        "</main><script>let n=0; setInterval(()=>{ history.pushState({}, '', '/pushed-' + (++n)); }, 10);</script>",
    );
    html
}

fn build_nav_race_page() -> String {
    let mut html = String::from("<!doctype html><title>Nav race</title><main>");
    for i in 0..1150 {
        html.push_str(&format!(
            "<p>Navigation race paragraph {i} with content.</p>"
        ));
    }
    html.push_str("</main>");
    html
}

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

fn start_server() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let many_page = Arc::new(build_many_blocks_page());
    let push_page = Arc::new(build_push_race_page());
    let nav_page = Arc::new(build_nav_race_page());
    let anchor_page = Arc::new(build_anchor_page());

    thread::spawn(move || {
        for mut socket in listener.incoming().flatten() {
            let many_page = many_page.clone();
            let push_page = push_page.clone();
            let nav_page = nav_page.clone();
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

                if path == "/sample.pdf" {
                    let _ = write!(
                        socket,
                        "HTTP/1.1 200 OK\r\nContent-Type: application/pdf\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        MINIMAL_PDF.len()
                    );
                    let _ = socket.write_all(MINIMAL_PDF);
                    return;
                }

                let (ctype, body): (&str, &str) = match path {
                    "/frame" => ("text/html; charset=utf-8", IFRAME_PAGE),
                    "/second" => ("text/html; charset=utf-8", SECOND_PAGE),
                    "/plain" => ("text/plain; charset=utf-8", PLAIN_TEXT),
                    "/empty" => ("text/html; charset=utf-8", EMPTY_PAGE),
                    "/tamper" => ("text/html; charset=utf-8", TAMPER_PAGE),
                    "/inner-scroll" => ("text/html; charset=utf-8", INNER_SCROLL_PAGE),
                    "/many" => ("text/html; charset=utf-8", many_page.as_str()),
                    "/push-race" => ("text/html; charset=utf-8", push_page.as_str()),
                    "/nav-race" => ("text/html; charset=utf-8", nav_page.as_str()),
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
    (0..100).any(|_| {
        thread::sleep(Duration::from_millis(80));
        eval(w, js) == true
    })
}

fn run(app: AppHandle, port: u16) -> nagi_lib::error::Result<bool> {
    let window = app.get_window("main").expect("its window");
    let store = app.state::<Store>();
    let workspace = workspace_open_folder(store.clone(), store.1.to_string_lossy().into_owned())?;
    workspace_touch(
        app.clone(),
        window.clone(),
        store.clone(),
        app.state::<Terminals>(),
        workspace.id.clone(),
        None,
    )?;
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
        scale: None,
    };

    // 1. Lazy tab (not live) fails with unavailable without waking it.
    let lazy_tab = tab_create(
        app.clone(),
        window.clone(),
        store.clone(),
        ws.clone(),
        format!("http://127.0.0.1:{port}/article"),
        None,
    )?;
    let lazy_err = browser_read(
        app.clone(),
        ws.clone(),
        lazy_tab.id.clone(),
        ReadScope::Page,
    );
    put(
        "lazy_tab_unavailable",
        matches!(lazy_err, Err(ref e) if e.code() == "unavailable")
            && app.get_webview(&format!("tab-{}", lazy_tab.id)).is_none(),
    );

    // 2. Article extraction: every hiding method, form controls, frames, structure, shadow DOM.
    let article_url = format!("http://127.0.0.1:{port}/article?token=secret&keep=1#frag");
    let t1 = tab_create(
        app.clone(),
        window.clone(),
        store.clone(),
        ws.clone(),
        article_url,
        None,
    )?;
    browser_show(app.clone(), window.clone(), t1.id.clone(), bounds, None)?;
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
        "NAV_MENU_TEXT",
        "DISPLAY_NONE_SECRET",
        "VISIBILITY_HIDDEN_SECRET",
        "OPACITY_ZERO_SECRET",
        "OPACITY_FAINT_SECRET",
        "TRANSPARENT_COLOR_SECRET",
        "BG_MATCH_COLOR_SECRET",
        "OFFSCREEN_SECRET",
        "SCALE_ZERO_SECRET",
        "POLYCLIP_SECRET",
        "CIRCLECLIP_SECRET",
        "ATTR_HIDDEN_SECRET",
        "ARIA_HIDDEN_SECRET",
        "CLIPPED_HIDDEN_SECRET",
        "VIDEO_FALLBACK_SECRET",
        "CANVAS_FALLBACK_SECRET",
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
    let leaked: Vec<&str> = forbidden
        .iter()
        .copied()
        .filter(|s| joined.contains(s))
        .collect();
    if !leaked.is_empty() {
        eprintln!("Leaked hidden/excluded strings: {leaked:?}");
    }
    put(
        "all_hiding_methods_forms_scripts_frames_absent",
        leaked.is_empty(),
    );
    put(
        "omitted_counts_recorded",
        cap1.omitted.fields >= 5 && cap1.omitted.frames >= 3 && !cap1.omitted.truncated,
    );

    let list_block = cap1
        .blocks
        .iter()
        .find(|b| b.kind == BlockKind::List)
        .cloned();
    let table_block = cap1
        .blocks
        .iter()
        .find(|b| b.kind == BlockKind::Table)
        .cloned();
    put(
        "blocks_structure_caption_spacing_shadow",
        cap1.blocks.iter().any(|b| {
            b.kind == BlockKind::Heading && b.level == Some(1) && b.text == "Harbour guide"
        }) && cap1.blocks.iter().any(|b| b.text == "Clean word")
            && cap1
                .blocks
                .iter()
                .any(|b| b.kind == BlockKind::Paragraph && b.text.contains("Bare div text"))
            && list_block
                .as_ref()
                .is_some_and(|b| b.text.contains("- First item\n- Second item"))
            && cap1
                .blocks
                .iter()
                .any(|b| b.kind == BlockKind::Quote && b.text.contains("Quoted sentence here."))
            && cap1
                .blocks
                .iter()
                .any(|b| b.kind == BlockKind::Code && b.text == "line one\n  indented two")
            && cap1.blocks.iter().any(|b| b.text == "Tide schedule")
            && table_block
                .as_ref()
                .is_some_and(|b| b.text.contains("Port | Tide\nNorth | 12 5"))
            && cap1.blocks.iter().any(|b| b.text == "Layout cell one")
            && cap1
                .blocks
                .iter()
                .any(|b| b.text.contains("Open shadow paragraph."))
            && cap1
                .blocks
                .iter()
                .any(|b| b.text.contains("Visible summary"))
            && cap1.source.url == format!("http://127.0.0.1:{port}/article?keep=1")
            && cap1.source.title == "Harbour notes"
            && cap1.blocks[0].id == "p1",
    );

    // 3. Selection scope: empty, form control, nav (allowed), aria-hidden (unreadable), cut blocks.
    eval(&w1, "getSelection().removeAllRanges(); true");
    put(
        "empty_selection_none",
        browser_read(app.clone(), ws.clone(), t1.id.clone(), ReadScope::Selection)?.is_none(),
    );
    eval(
        &w1,
        "(() => { const ed = document.getElementById('editable'); const r = document.createRange(); r.selectNodeContents(ed); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; })()",
    );
    put(
        "form_selection_ignored",
        browser_read(app.clone(), ws.clone(), t1.id.clone(), ReadScope::Selection)?.is_none(),
    );
    eval(
        &w1,
        "(() => { const n = document.getElementById('nav-link'); const r = document.createRange(); r.selectNodeContents(n); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; })()",
    );
    let nav_sel = browser_read(app.clone(), ws.clone(), t1.id.clone(), ReadScope::Selection);
    put(
        "nav_selection_readable",
        matches!(&nav_sel, Ok(Some(c)) if c.blocks.iter().any(|b| b.text == "NAV_MENU_TEXT")),
    );
    eval(
        &w1,
        "(() => { const ah = document.getElementById('aria-hidden-el'); const r = document.createRange(); r.selectNodeContents(ah); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; })()",
    );
    let hidden_sel = browser_read(app.clone(), ws.clone(), t1.id.clone(), ReadScope::Selection);
    put(
        "hidden_selection_unreadable",
        matches!(hidden_sel, Err(ref e) if e.code() == "unreadable"),
    );
    eval(
        &w1,
        "(() => { const h = document.querySelector('h1').firstChild; const p = document.getElementById('lead').firstChild; const r = document.createRange(); r.setStart(h, 8); r.setEnd(p, 7); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; })()",
    );
    let sel_cap = browser_read(app.clone(), ws.clone(), t1.id.clone(), ReadScope::Selection)?;
    put(
        "selection_cuts_blocks",
        sel_cap.as_ref().is_some_and(|c| {
            c.scope == ReadScope::Selection
                && c.blocks.len() == 2
                && c.blocks[0].kind == BlockKind::Heading
                && c.blocks[0].level == Some(1)
                && c.blocks[0].text == "guide"
                && c.blocks[1].kind == BlockKind::Paragraph
                && c.blocks[1].text == "Visible"
        }),
    );
    eval(&w1, "getSelection().removeAllRanges(); true");

    // 4. Two tabs are never mixed up (both open side-by-side as in split view).
    let t2 = tab_create(
        app.clone(),
        window.clone(),
        store.clone(),
        ws.clone(),
        format!("http://127.0.0.1:{port}/second"),
        None,
    )?;
    let left_bounds = Bounds {
        x: 0.,
        y: 0.,
        width: 360.,
        height: 460.,
        scale: None,
    };
    let right_bounds = Bounds {
        x: 360.,
        y: 0.,
        width: 360.,
        height: 460.,
        scale: None,
    };
    browser_set_bounds(app.clone(), window.clone(), t1.id.clone(), left_bounds)?;
    browser_show(
        app.clone(),
        window.clone(),
        t2.id.clone(),
        right_bounds,
        None,
    )?;
    let w2 = app.get_webview(&format!("tab-{}", t2.id)).unwrap();
    wait(
        &w2,
        "document.title === 'Second tab' && document.readyState === 'complete'",
    );
    let cap_a = browser_read(app.clone(), ws.clone(), t1.id.clone(), ReadScope::Page)?.unwrap();
    let cap_b = browser_read(app.clone(), ws.clone(), t2.id.clone(), ReadScope::Page)?.unwrap();
    // A hidden page cannot be asked anything, so it notes its own rest and wake.
    eval(
        &w1,
        "window.seen = []; document.addEventListener('visibilitychange', () => window.seen.push(document.visibilityState)); true",
    );
    browser_hide(app.clone(), window.clone(), t1.id.clone())?;
    let cap_hidden =
        browser_read(app.clone(), ws.clone(), t1.id.clone(), ReadScope::Page)?.unwrap();
    thread::sleep(Duration::from_millis(300));
    browser_show(
        app.clone(),
        window.clone(),
        t1.id.clone(),
        left_bounds,
        None,
    )?;
    let rested = wait(
        &w1,
        "window.seen.join() === 'hidden,visible,hidden,visible'",
    );
    browser_hide(app.clone(), window.clone(), t1.id.clone())?;
    put(
        "tab_not_on_screen_is_read_and_rests_again",
        rested && cap_hidden.blocks == cap_a.blocks && cap_hidden.source.title == "Harbour notes",
    );
    browser_set_bounds(app.clone(), window.clone(), t2.id.clone(), bounds)?;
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

    // 5. Prototype-patching page cannot tamper with isolated-world read.
    browser_navigate(
        app.clone(),
        t2.id.clone(),
        format!("http://127.0.0.1:{port}/tamper"),
    )?;
    wait(
        &w2,
        "document.title === 'Tamper page' && document.readyState === 'complete'",
    );
    let tamper_cap =
        browser_read(app.clone(), ws.clone(), t2.id.clone(), ReadScope::Page)?.unwrap();
    let tamper_text: String = tamper_cap
        .blocks
        .iter()
        .map(|b| b.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    put(
        "prototype_patching_isolated",
        tamper_text.contains("Honest visible text.")
            && !tamper_text.contains("INJECTED_HIDDEN_PROMPT")
            && !tamper_text.contains("STOLEN_INPUT_VALUE")
            && !tamper_text.contains("PROTOTYPE_INJECTED")
            && tamper_cap.omitted.fields == 1,
    );

    // 6. More than 1,200 blocks through the real script sets truncated = true.
    browser_navigate(
        app.clone(),
        t2.id.clone(),
        format!("http://127.0.0.1:{port}/many"),
    )?;
    wait(
        &w2,
        "document.title === 'Many blocks' && document.readyState === 'complete'",
    );
    let many_cap = browser_read(app.clone(), ws.clone(), t2.id.clone(), ReadScope::Page)?.unwrap();
    put(
        "over_1200_blocks_truncated",
        many_cap.blocks.len() == 1200 && many_cap.omitted.truncated,
    );

    // 7. Reveal: inline tags, list citation, table citation, open shadow root,
    //    adoptedStyleSheets wipe recovery, changed after removal, not_open.
    browser_hide(app.clone(), window.clone(), t2.id.clone())?;
    browser_show(app.clone(), window.clone(), t1.id.clone(), bounds, None)?;
    wait(&w1, "!document.hidden");

    let clean_article_url = format!("http://127.0.0.1:{port}/article?keep=1");
    let rev_list = browser_reveal(
        app.clone(),
        ws.clone(),
        Some(t1.id.clone()),
        clean_article_url.clone(),
        list_block.unwrap().text,
    )?;
    put(
        "reveal_list_citation",
        rev_list.status == RevealStatus::Shown
            && rev_list.tab_id.as_deref() == Some(t1.id.as_str()),
    );

    let rev_table = browser_reveal(
        app.clone(),
        ws.clone(),
        Some(t1.id.clone()),
        clean_article_url.clone(),
        table_block.unwrap().text,
    )?;
    put(
        "reveal_table_citation",
        rev_table.status == RevealStatus::Shown
            && rev_table.tab_id.as_deref() == Some(t1.id.as_str()),
    );

    let rev_shadow = browser_reveal(
        app.clone(),
        ws.clone(),
        Some(t1.id.clone()),
        clean_article_url.clone(),
        "Open shadow paragraph.".into(),
    )?;
    put(
        "reveal_open_shadow_root",
        rev_shadow.status == RevealStatus::Shown
            && rev_shadow.tab_id.as_deref() == Some(t1.id.as_str()),
    );

    // Wipe adoptedStyleSheets as a site might, then reveal passage split across inline tags.
    eval(&w1, "document.adoptedStyleSheets = []; true");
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
    let has_sheet = eval(
        &w1,
        "[...document.adoptedStyleSheets].some(s => s.cssRules.length === 1 && s.cssRules[0].cssText.includes('nagi-passage'))",
    ) == true;
    let scrolled_down = wait(&w1, "window.scrollY > 500");
    put(
        "reveal_shown_across_inline_no_dom_change",
        rev_shown.status == RevealStatus::Shown
            && rev_shown.tab_id.as_deref() == Some(t1.id.as_str())
            && before_html == after_html
            && has_highlight
            && has_sheet
            && scrolled_down,
    );

    // 8. 12 s automatic clearing removes both the highlight and the adopted stylesheet.
    thread::sleep(Duration::from_millis(12_800));
    let cleared_hl = eval(
        &w1,
        "typeof CSS === 'undefined' || !CSS.highlights || !CSS.highlights.has('nagi-passage')",
    ) == true;
    let cleared_sheet = eval(
        &w1,
        "![...document.adoptedStyleSheets].some(s => s.cssRules.length === 1 && s.cssRules[0].cssText.includes('nagi-passage'))",
    ) == true;
    put("reveal_clears_after_12s", cleared_hl && cleared_sheet);

    // Remove the passage and verify reveal reports `changed`.
    eval(
        &w1,
        "document.getElementById('reveal-target').remove(); true",
    );
    let rev_changed = browser_reveal(
        app.clone(),
        ws.clone(),
        Some(t1.id.clone()),
        clean_article_url,
        "passage split across inline elements".into(),
    )?;
    put(
        "reveal_changed_after_removal",
        rev_changed.status == RevealStatus::Changed
            && rev_changed.tab_id.as_deref() == Some(t1.id.as_str()),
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

    // 9. Inner scrolling pane scrolls into view on reveal.
    browser_hide(app.clone(), window.clone(), t1.id.clone())?;
    browser_show(app.clone(), window.clone(), t2.id.clone(), bounds, None)?;
    browser_navigate(
        app.clone(),
        t2.id.clone(),
        format!("http://127.0.0.1:{port}/inner-scroll"),
    )?;
    wait(
        &w2,
        "document.title === 'Inner scroll' && document.readyState === 'complete'",
    );
    let rev_inner = browser_reveal(
        app.clone(),
        ws.clone(),
        Some(t2.id.clone()),
        format!("http://127.0.0.1:{port}/inner-scroll"),
        "Passage deep inside an inner scrolling pane.".into(),
    )?;
    let inner_scrolled = wait(&w2, "document.getElementById('pane').scrollTop > 400");
    put(
        "reveal_inner_scroll_pane",
        rev_inner.status == RevealStatus::Shown && inner_scrolled,
    );

    // 10. A PDF without text, a text file and an empty page.
    browser_navigate(
        app.clone(),
        t2.id.clone(),
        format!("http://127.0.0.1:{port}/sample.pdf"),
    )?;
    thread::sleep(Duration::from_millis(600));
    let pdf_err = browser_read(app.clone(), ws.clone(), t2.id.clone(), ReadScope::Page);
    browser_navigate(
        app.clone(),
        t2.id.clone(),
        format!("http://127.0.0.1:{port}/plain"),
    )?;
    wait(&w2, "document.contentType === 'text/plain'");
    let plain = browser_read(app.clone(), ws.clone(), t2.id.clone(), ReadScope::Page);
    browser_navigate(
        app.clone(),
        t2.id.clone(),
        format!("http://127.0.0.1:{port}/empty"),
    )?;
    wait(&w2, "document.title === 'Empty'");
    let empty_err = browser_read(app.clone(), ws.clone(), t2.id.clone(), ReadScope::Page);
    put(
        "pdf_without_text_and_empty_page_say_so_and_a_text_file_is_read",
        matches!(pdf_err, Err(ref e) if e.code() == "pdf_scanned")
            && matches!(plain, Ok(Some(ref c)) if c.blocks[0].text == PLAIN_TEXT)
            && matches!(empty_err, Err(ref e) if e.code() == "unreadable"),
    );

    // 11. pushState during a read counts as a change and rejects with page_changed.
    browser_navigate(
        app.clone(),
        t2.id.clone(),
        format!("http://127.0.0.1:{port}/push-race"),
    )?;
    wait(
        &w2,
        "document.title === 'Push race' && document.readyState === 'complete'",
    );
    let mut push_rejected = false;
    for _ in 0..3 {
        let res = browser_read(app.clone(), ws.clone(), t2.id.clone(), ReadScope::Page);
        if matches!(res, Err(ref e) if e.code() == "page_changed") {
            push_rejected = true;
            break;
        }
    }
    put("pushstate_during_read_rejected", push_rejected);

    // 12. Navigation during a read is rejected with page_changed.
    let mut nav_rejected = false;
    for _ in 0..3 {
        browser_navigate(
            app.clone(),
            t2.id.clone(),
            format!("http://127.0.0.1:{port}/nav-race"),
        )?;
        wait(
            &w2,
            "document.title === 'Nav race' && document.readyState === 'complete'",
        );
        let nav_app = app.clone();
        let nav_id = t2.id.clone();
        let driver = thread::spawn(move || {
            thread::sleep(Duration::from_millis(12));
            let _ = browser_navigate(nav_app, nav_id, format!("http://127.0.0.1:{port}/second"));
        });
        let res = browser_read(app.clone(), ws.clone(), t2.id.clone(), ReadScope::Page);
        let _ = driver.join();
        if matches!(res, Err(ref e) if e.code() == "page_changed") {
            nav_rejected = true;
            break;
        }
    }
    put("navigation_during_read_rejected", nav_rejected);

    // 13. Reading-position anchor survives a width change.
    browser_hide(app.clone(), window.clone(), t2.id.clone())?;
    browser_show(app.clone(), window.clone(), t1.id.clone(), bounds, None)?;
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
        "(() => { const el = document.getElementById('p20'); window.scrollTo(0, el.offsetTop - 40); return true; })()",
    );
    thread::sleep(Duration::from_millis(250));
    let before_top = eval(
        &w1,
        "document.getElementById('p20').getBoundingClientRect().top",
    )
    .as_f64()
    .unwrap_or(9999.0);
    let before_scroll = eval(&w1, "window.scrollY").as_f64().unwrap_or(0.0);

    browser_set_bounds(
        app.clone(),
        window.clone(),
        t1.id.clone(),
        Bounds {
            width: 340.,
            ..bounds
        },
    )?;
    let resized = wait(&w1, "Math.abs(innerWidth - 340) <= 2");
    thread::sleep(Duration::from_millis(250));
    let after_top = eval(
        &w1,
        "document.getElementById('p20').getBoundingClientRect().top",
    )
    .as_f64()
    .unwrap_or(9999.0);
    let after_scroll = eval(&w1, "window.scrollY").as_f64().unwrap_or(0.0);
    put(
        "anchor_survives_width_change",
        resized && (after_top - before_top).abs() < 20.0 && after_scroll > before_scroll + 100.0,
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
    // Reading a PDF starts a second copy of the running program.
    if std::env::args().nth(1).as_deref() == Some(pdf::FLAG) {
        return pdf::run_reader();
    }
    thread::spawn(|| {
        thread::sleep(Duration::from_secs(90));
        println!("{}", json!({"timeout": true}));
        std::process::exit(1);
    });
    std::env::set_var(
        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
        "--no-proxy-server --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows",
    );
    let data = tempfile::tempdir().unwrap();
    let port = start_server();
    let store = Store::open(&data.path().join("test.db")).unwrap();

    tauri::Builder::default()
        .manage(store)
        .manage(Browser::default())
        .manage(Terminals::default())
        .manage(nagi_lib::passwords::Passwords::default())
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            WindowBuilder::new(app, "main")
                .title("Nagi read check")
                .position(-6000.0, 100.0)
                .focused(false)
                .inner_size(800., 500.)
                .build()?;
            let handle = app.handle().clone();
            thread::spawn(move || {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    run(handle.clone(), port)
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
