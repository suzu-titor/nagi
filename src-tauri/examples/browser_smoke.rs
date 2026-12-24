//! Offline WebView2 integration check. The synthetic hostname is mapped to
//! the loopback server only in this process's disposable WebView2 environment.
use nagi_lib::{browser::*, store::Store, workspace::*};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};
use tauri::{window::WindowBuilder, AppHandle, Manager, Webview};
const PAGE: &str = r#"<!doctype html><title>Local test</title><h1>Sample passage</h1>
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
                    let _=write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",PAGE.len(),PAGE);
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
fn run(app: AppHandle, port: u16) -> nagi_lib::error::Result<bool> {
    let store = app.state::<Store>();
    let workspace = workspace_open_folder(store.clone(), store.1.to_string_lossy().into_owned())?;
    workspace_touch(app.clone(), store.clone(), workspace.id.clone())?;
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
    };
    for (origin, host) in [("loopback", "127.0.0.1"), ("remote", "nagi-smoke.invalid")] {
        let url = format!("http://{host}:{port}/?token=private#fragment");
        let t = tab_create(store.clone(), workspace.id.clone(), url.clone(), None)?;
        let id = t.id;
        let label = format!("tab-{id}");
        put(&format!("{origin}_lazy"), app.get_webview(&label).is_none());
        browser_show(app.clone(), id.clone(), bounds)?;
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
        eval(
            &w,
            "window.getSelection=()=>({toString:()=> 'a'.repeat(50000)});true",
        );
        let sel = browser_capture_selection(app.clone(), id.clone())?.unwrap_or(Value::Null);
        put(
            &format!("{origin}_cap"),
            sel["text"].as_str().is_some_and(|s| s.len() == 20000) && sel["truncated"] == true,
        );
        eval(
            &w,
            "window.getSelection=()=>({toString:()=>({text:'odd'})});true",
        );
        put(
            &format!("{origin}_odd"),
            browser_capture_selection(app.clone(), id.clone())?.is_none(),
        );
        put(
            &format!("{origin}_png"),
            browser_snapshot(app.clone(), id.clone())?
                .is_some_and(|s| s.starts_with("data:image/png;base64,iVBOR")),
        );
        browser_hide_all(app.clone())?;
        put(
            &format!("{origin}_hidden"),
            wait(&w, "document.hidden") && browser_show(app.clone(), id.clone(), bounds).is_err(),
        );
        workspace_touch(app.clone(), store.clone(), workspace.id.clone())?;
        browser_show(app.clone(), id.clone(), bounds)?;
        put(&format!("{origin}_restored"), wait(&w, "!document.hidden"));
        tab_close(app.clone(), store.clone(), id.clone())?;
        put(
            &format!("{origin}_closed"),
            browser_show(app.clone(), id.clone(), bounds).is_err(),
        );
        put(
            &format!("{origin}_reopened"),
            tab_reopen(app.clone(), store.clone(), workspace.id.clone())?
                .is_some_and(|t| t.id == id),
        );
    }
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
            WindowBuilder::new(app, "main")
                .title("Nagi browser check")
                .focused(false)
                .inner_size(520., 360.)
                .build()?;
            let handle = app.handle().clone();
            thread::spawn(move || {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    run(handle.clone(), port)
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
