//! Offline WebView2 integration check. The synthetic hostname is mapped to
//! the loopback server only in this process's disposable WebView2 environment.
use nagi_lib::{browser::*, store::Store, terminal::Terminals, workspace::*};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{Read, Write},
    net::TcpListener,
    sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::Duration,
};
use tauri::{window::WindowBuilder, AppHandle, Listener, Manager, Webview};
const FAVICON_PNG: &[u8] = &[
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0,
    0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248, 207, 192, 240, 31, 0,
    5, 0, 1, 255, 137, 153, 61, 29, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
];
const NO_ICON_PAGE: &str = "<!doctype html><title>Other origin</title><p>No icon</p>";
const TALL_PAGE: &str =
    "<!doctype html><title>Tall page</title><div style=\"height:4000px\">Tall</div>";
const PAGE: &str = r#"<!doctype html><link rel="icon" type="image/png" href="/favicon.png"><title>Local test</title><h1>Sample passage</h1>
<script>
window.results={};
for(const cmd of ['privileged_ping','plugin:app|version','plugin:dialog|open','plugin:event|listen']){
 try{
 const t=window.__TAURI_INTERNALS__;
 if(!t?.invoke){results[cmd]='absent';continue}
 results[cmd]='pending';
 t.invoke(cmd,{event:'browser:tab',target:{kind:'Any'},handler:42}).then(()=>results[cmd]='allowed',()=>results[cmd]='rejected');
 }catch{results[cmd]='blocked'}
}
try{window.open('/unexpected')}catch{}
try{location.href='file:///nagi-smoke-nonexistent.html'}catch{}
document.body.style.height='4000px';
</script>"#;
static DISPATCHED: AtomicUsize = AtomicUsize::new(0);
static DENIED: AtomicUsize = AtomicUsize::new(0);

#[tauri::command]
fn privileged_ping() -> bool {
    DISPATCHED.fetch_add(1, Ordering::SeqCst);
    true
}
fn server() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    thread::spawn(move || {
        for mut socket in listener.incoming().flatten() {
            thread::spawn(move || {
                let mut buf = [0; 4096];
                let _ = socket.set_read_timeout(Some(Duration::from_secs(3)));
                if let Ok(n) = socket.read(&mut buf) {
                    if buf[..n].starts_with(b"GET /unexpected ") {
                        println!("{}", json!({"popup_blocked":false}));
                        std::process::exit(1)
                    }
                    if buf[..n].starts_with(b"GET /favicon.png ") {
                        let _ = write!(
                            socket,
                            "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            FAVICON_PNG.len()
                        );
                        let _ = socket.write_all(FAVICON_PNG);
                    } else if buf[..n].starts_with(b"GET /favicon.ico ") {
                        let _ = write!(
                            socket,
                            "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                        );
                    } else if buf[..n].starts_with(b"GET /noicon ") {
                        let _ = write!(
                            socket,
                            "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            NO_ICON_PAGE.len(),
                            NO_ICON_PAGE
                        );
                    } else if buf[..n].starts_with(b"GET /tall ") {
                        let _ = write!(
                            socket,
                            "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            TALL_PAGE.len(),
                            TALL_PAGE
                        );
                    } else {
                        let _ = write!(
                            socket,
                            "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            PAGE.len(),
                            PAGE
                        );
                    }
                }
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
    (0..50).any(|_| {
        thread::sleep(Duration::from_millis(100));
        eval(w, js) == true
    })
}
fn run(
    app: AppHandle,
    port: u16,
    events: Arc<Mutex<HashMap<String, Value>>>,
) -> nagi_lib::error::Result<bool> {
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
    let mut probes = serde_json::Map::new();
    let mut checks = serde_json::Map::new();
    let mut put = |name: &str, ok: bool| {
        checks.insert(name.to_string(), json!(ok));
    };
    let bounds = Bounds {
        x: 10.,
        y: 10.,
        width: 480.,
        height: 320.,
        scale: None,
    };
    for (origin, host) in [("loopback", "127.0.0.1"), ("remote", "nagi-smoke.invalid")] {
        let url = format!("http://{host}:{port}/?token=private#fragment");
        let t = tab_create(
            app.clone(),
            window.clone(),
            store.clone(),
            workspace.id.clone(),
            url.clone(),
            None,
        )?;
        let id = t.id;
        let label = format!("tab-{id}");
        put(&format!("{origin}_lazy"), app.get_webview(&label).is_none());
        browser_show(app.clone(), window.clone(), id.clone(), bounds, None)?;
        let w = app.get_webview(&label).unwrap();
        let loaded = wait(
            &w,
            "document.title==='Local test' && !!window.results && document.readyState==='complete'",
        );
        put(&format!("{origin}_loaded"), loaded);
        if !loaded {
            eprintln!("Failed to load {origin}: {:?}", w.url());
            continue;
        }
        wait(
            &w,
            "Object.entries(results).every(([k,v])=>k==='privileged_ping'||v!=='pending')",
        );
        thread::sleep(Duration::from_millis(500));
        let ipc = eval(&w, "window.results");
        probes.insert(origin.to_string(), ipc.clone());
        put(
            &format!("{origin}_ipc_blocked"),
            ipc.as_object().is_some_and(|o| {
                o.len() == 4
                    && o.iter().all(|(k, v)| {
                        matches!(v.as_str(), Some("absent" | "blocked" | "rejected"))
                            || (k == "privileged_ping"
                                && v == "pending"
                                && DISPATCHED.load(Ordering::SeqCst) == 0)
                    })
            }),
        );
        put(&format!("{origin}_file_blocked"), w.url()?.as_str() == url);
        put(
            &format!("{origin}_popup_blocked"),
            app.webviews().len() == 1,
        );
        for width in 400..420 {
            browser_set_bounds(
                app.clone(),
                window.clone(),
                id.clone(),
                Bounds {
                    width: width as f64,
                    ..bounds
                },
            )?
        }
        put(
            &format!("{origin}_resize"),
            wait(&w, "Math.abs(innerWidth-419)<=1"),
        );
        eval(
            &w,
            "getSelection().selectAllChildren(document.querySelector('h1'));true",
        );
        let sel = browser_capture_selection(app.clone(), id.clone())?.unwrap_or(Value::Null);
        put(
            &format!("{origin}_selection"),
            sel["text"] == "Sample passage"
                && sel["source"]["url"] == format!("http://{host}:{port}/"),
        );
        // What a page makes of its own functions is nothing to the reader.
        eval(
            &w,
            "window.getSelection=()=>({toString:()=> 'a'.repeat(50000)});true",
        );
        let sel = browser_capture_selection(app.clone(), id.clone())?.unwrap_or(Value::Null);
        put(
            &format!("{origin}_selection_not_faked"),
            sel["text"] == "Sample passage",
        );
        put(
            &format!("{origin}_png"),
            browser_snapshot(app.clone(), id.clone())?
                .is_some_and(|s| s.starts_with("data:image/png;base64,iVBOR")),
        );
        browser_hide_all(app.clone(), window.clone())?;
        put(
            &format!("{origin}_hidden"),
            wait(&w, "document.hidden")
                && browser_show(app.clone(), window.clone(), id.clone(), bounds, None).is_err(),
        );
        workspace_touch(
            app.clone(),
            window.clone(),
            store.clone(),
            app.state::<Terminals>(),
            workspace.id.clone(),
            None,
        )?;
        browser_show(app.clone(), window.clone(), id.clone(), bounds, None)?;
        put(&format!("{origin}_restored"), wait(&w, "!document.hidden"));
        let has_favicon = (0..50).any(|_| {
            if events
                .lock()
                .unwrap()
                .get(&id)
                .and_then(|v| v["favicon"].as_str())
                .is_some_and(|s| s.starts_with("data:image/png;base64,iVBOR"))
            {
                return true;
            }
            thread::sleep(Duration::from_millis(100));
            false
        });
        put(&format!("{origin}_favicon"), has_favicon);
        if origin == "remote" {
            let other = format!("http://127.0.0.1:{port}/noicon");
            browser_navigate(app.clone(), id.clone(), other.clone())?;
            let cleared = (0..50).any(|_| {
                if events.lock().unwrap().get(&id).is_some_and(|v| {
                    v["url"] == other && v["loading"] == false && v["favicon"].is_null()
                }) {
                    return true;
                }
                thread::sleep(Duration::from_millis(100));
                false
            });
            put("favicon_cleared_cross_origin", cleared);
        }
        tab_close(app.clone(), store.clone(), id.clone())?;
        put(
            &format!("{origin}_closed"),
            browser_show(app.clone(), window.clone(), id.clone(), bounds, None).is_err(),
        );
        put(
            &format!("{origin}_reopened"),
            tab_reopen(
                app.clone(),
                window.clone(),
                store.clone(),
                workspace.id.clone(),
                None,
            )?
            .is_some_and(|t| t.id == id),
        );
    }
    // Exercise sleep -> discard at 2x threshold -> recreate with scroll restored.
    std::env::set_var("NAGI_SUSPEND_AFTER_SECONDS", "1");
    start(app.clone());
    let tall_url = format!("http://127.0.0.1:{port}/tall");
    let discard_tab = tab_create(
        app.clone(),
        window.clone(),
        store.clone(),
        workspace.id.clone(),
        tall_url,
        None,
    )?;
    let did = discard_tab.id;
    let dlabel = format!("tab-{did}");
    browser_show(app.clone(), window.clone(), did.clone(), bounds, None)?;
    let dw = app.get_webview(&dlabel).unwrap();
    let tall_loaded = wait(
        &dw,
        "document.title==='Tall page' && document.readyState==='complete'",
    );
    eval(&dw, "window.scrollTo(0, 250); window.scrollY");
    browser_hide(app.clone(), window.clone(), did.clone())?;
    let discarded = tall_loaded
        && (0..100).any(|_| {
            if app.get_webview(&dlabel).is_none()
                && events
                    .lock()
                    .unwrap()
                    .get(&did)
                    .is_some_and(|v| v["live"] == false)
            {
                return true;
            }
            thread::sleep(Duration::from_millis(100));
            false
        });
    put("discarded", discarded);
    browser_show(app.clone(), window.clone(), did.clone(), bounds, None)?;
    let dw2 = app.get_webview(&dlabel).unwrap();
    let restored = wait(
        &dw2,
        "document.title==='Tall page' && Math.abs(window.scrollY - 250) < 10",
    ) && events
        .lock()
        .unwrap()
        .get(&did)
        .is_some_and(|v| v["live"] == true);
    put("discard_restored", restored);
    tab_close(app.clone(), store.clone(), did)?;
    // WebView2 may drop IPC without settling the JS promise. Check the actual
    // command body as well, after closing both origins.
    put(
        "no_privileged_dispatch",
        DISPATCHED.load(Ordering::SeqCst) == 0,
    );
    let ok = checks.values().all(|v| v == true);
    println!(
        "{}",
        json!({"checks":checks,"ipc":probes,"app_guard_denials":DENIED.load(Ordering::SeqCst),"passed":ok})
    );
    Ok(ok)
}
fn main() {
    thread::spawn(|| {
        thread::sleep(Duration::from_secs(52));
        println!("{}", json!({"timeout":true}));
        std::process::exit(1)
    });
    std::env::set_var(
        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
        "--no-proxy-server --host-resolver-rules=\"MAP nagi-smoke.invalid 127.0.0.1\"",
    );
    let data = tempfile::tempdir().unwrap();
    let port = server();
    let store = Store::open(&data.path().join("test.db")).unwrap();
    let commands: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool =
        tauri::generate_handler![privileged_ping];
    tauri::Builder::default()
        .manage(store)
        .manage(Browser::default())
        .manage(Terminals::default())
        .manage(nagi_lib::passwords::Passwords::default())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(move |invoke: tauri::ipc::Invoke<tauri::Wry>| {
            if invoke.message.webview_ref().label() != nagi_lib::UI_WEBVIEW {
                DENIED.fetch_add(1, Ordering::SeqCst);
                invoke.resolver.reject("forbidden");
                return true;
            }
            commands(invoke)
        })
        .setup(move |app| {
            let events: Arc<Mutex<HashMap<String, Value>>> = Arc::new(Mutex::new(HashMap::new()));
            let seen = events.clone();
            app.listen_any("browser:tab", move |event| {
                if let Ok(v) = serde_json::from_str::<Value>(event.payload()) {
                    if let Some(id) = v["id"].as_str() {
                        seen.lock().unwrap().insert(id.to_owned(), v);
                    }
                }
            });
            WindowBuilder::new(app, "main")
                .title("Nagi browser check")
                .focused(false)
                .inner_size(520., 360.)
                .build()?;
            let handle = app.handle().clone();
            thread::spawn(move || {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    run(handle.clone(), port, events)
                }));
                let ok = matches!(result, Ok(Ok(true)));
                if !ok {
                    eprintln!("{result:?}");
                    println!("{}", json!({"passed":false}));
                }
                handle.exit(if ok { 0 } else { 1 });
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("run");
}
