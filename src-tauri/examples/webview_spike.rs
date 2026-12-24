//! Foundation proof: real remote pages in native child webviews beside trusted UI.
//! Prints one JSON evidence object and exits non-zero if a required check fails.
//! Run: cargo run --example webview_spike [-- --hold SECONDS]
use serde_json::{json, Map, Value};
use std::{sync::mpsc, time::Duration};
use tauri::{
    webview::WebviewBuilder, window::WindowBuilder, LogicalPosition, LogicalSize, Rect, Webview,
    WebviewUrl,
};

#[tauri::command]
fn privileged_ping() -> &'static str {
    "native-reached"
}

fn eval(w: &Webview, js: &str) -> Value {
    let (tx, rx) = mpsc::channel();
    if let Err(e) = w.eval_with_callback(js, move |s| {
        let _ = tx.send(s);
    }) {
        return json!({ "evalError": e.to_string() });
    }
    match rx.recv_timeout(Duration::from_secs(8)) {
        Ok(s) => serde_json::from_str(&s).unwrap_or(Value::String(s)),
        Err(_) => json!("timeout"),
    }
}

fn wait_for(w: &Webview, js: &str, tries: u32) -> bool {
    (0..tries).any(|_| {
        std::thread::sleep(Duration::from_millis(250));
        eval(w, js) == json!(true)
    })
}

fn place(w: &Webview, x: f64, y: f64, width: f64, height: f64) {
    w.set_bounds(Rect {
        position: LogicalPosition::new(x, y).into(),
        size: LogicalSize::new(width, height).into(),
    })
    .expect("set_bounds");
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let hold = args
        .iter()
        .position(|a| a == "--hold")
        .and_then(|i| args.get(i + 1)?.parse().ok())
        .unwrap_or(0);
    let data = std::env::temp_dir().join(format!("nagi-spike-{}", std::process::id()));
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![privileged_ping])
        .setup(move |app| {
            let window = WindowBuilder::new(app, "main")
                .title("nagi webview spike")
                .inner_size(1200.0, 760.0)
                .build()?;
            std::thread::spawn(move || {
                let add = |label: &str, url: &str| {
                    window
                        .add_child(
                            WebviewBuilder::new(label, WebviewUrl::External(url.parse().unwrap()))
                                .data_directory(data.clone()),
                            LogicalPosition::new(0.0, 0.0),
                            LogicalSize::new(1200.0, 760.0),
                        )
                        .expect("add_child")
                };
                let ui = add("ui", "data:text/html,<body style='margin:0;background:%23d8d8d6;font:14px sans-serif'><input id=a value=address autofocus style='margin:8px'></body>");
                let one = add("tab-1", "https://example.com/");
                place(&one, 220.0, 44.0, 980.0, 716.0);
                let two = add("tab-2", "https://www.rust-lang.org/");
                place(&two, 710.0, 44.0, 490.0, 716.0);
                place(&one, 220.0, 44.0, 484.0, 716.0);

                let mut out = Map::new();
                let loaded = "document.readyState==='complete' && location.protocol==='https:'";
                out.insert("page_one_loaded".into(), json!(wait_for(&one, loaded, 60)));
                out.insert("page_two_loaded".into(), json!(wait_for(&two, loaded, 60)));

                std::thread::sleep(Duration::from_millis(300));
                let near = |v: Value, want: f64| (v.as_f64().unwrap_or(-1.0) - want).abs() <= 1.0;
                out.insert("split_bounds_match".into(), json!(near(eval(&one, "innerWidth"), 484.0) && near(eval(&two, "innerWidth"), 490.0)));
                for step in 0..40 {
                    let w = 300.0 + step as f64 * 10.0;
                    place(&one, 220.0, 44.0, w, 716.0);
                    place(&two, 226.0 + w, 44.0, 974.0 - w, 716.0);
                }
                std::thread::sleep(Duration::from_millis(400));
                out.insert("rapid_resize_settles".into(), json!(near(eval(&one, "innerWidth"), 690.0) && near(eval(&two, "innerWidth"), 284.0)));

                let sel = eval(&one, "(()=>{const r=document.createRange();r.selectNodeContents(document.querySelector('h1'));const s=getSelection();s.removeAllRanges();s.addRange(r);return {text:String(s),url:location.href,title:document.title}})()");
                out.insert("selection_pulled_by_host".into(), json!(sel["text"] == "Example Domain"));
                out.insert("selection".into(), sel);

                eval(&one, "window.__r='pending';try{const t=window.__TAURI_INTERNALS__;t?t.invoke('privileged_ping').then(v=>__r='REACHED:'+v,e=>__r='denied:'+e):__r='no-bridge'}catch(e){__r='threw:'+e};0");
                std::thread::sleep(Duration::from_millis(900));
                let ipc = eval(&one, "window.__r");
                out.insert("remote_ipc_blocked".into(), json!(ipc.as_str().is_some_and(|s| !s.contains("REACHED"))));
                out.insert("remote_ipc_result".into(), ipc);

                one.set_focus().unwrap();
                std::thread::sleep(Duration::from_millis(400));
                let page_focus = eval(&one, "document.hasFocus()");
                ui.set_focus().unwrap();
                std::thread::sleep(Duration::from_millis(400));
                out.insert("focus_moves_page_then_ui".into(), json!([page_focus, eval(&one, "document.hasFocus()"), eval(&ui, "document.hasFocus()")]));

                one.hide().unwrap();
                std::thread::sleep(Duration::from_millis(300));
                let hidden = eval(&one, "document.visibilityState");
                one.show().unwrap();
                std::thread::sleep(Duration::from_millis(300));
                out.insert("switch_hides_and_restores".into(), json!([hidden, eval(&one, "document.visibilityState")]));
                out.insert("scale_factor".into(), json!(window.scale_factor().unwrap()));
                out.insert("device_pixel_ratio".into(), eval(&one, "devicePixelRatio"));

                let required = ["page_one_loaded", "page_two_loaded", "split_bounds_match", "rapid_resize_settles", "selection_pulled_by_host", "remote_ipc_blocked"];
                let ok = required.iter().all(|k| out[*k] == json!(true));
                out.insert("required_checks_pass".into(), json!(ok));
                println!("{}", serde_json::to_string_pretty(&out).unwrap());
                std::thread::sleep(Duration::from_secs(hold));
                std::process::exit(if ok { 0 } else { 1 });
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("run");
}
