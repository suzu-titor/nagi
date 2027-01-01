//! Questions to a page through the browser's side of DevTools, the same for either engine.
//! The page never sees them, and no port is opened for them.
use super::{native::call_cdp, *};
use crate::error::Unread;

/// The page itself, without its embedded frames.
pub(super) struct MainFrame {
    id: String,
    pub url: String,
    pub pdf: bool,
}
pub(super) fn main_frame(w: &Webview, timeout: Duration) -> Result<MainFrame> {
    let deadline = Instant::now() + timeout;
    let tree = call_cdp(w, "Page.getFrameTree", &json!({}), deadline, 256 * 1024)?;
    let text = |key: &str| {
        let found = tree.pointer(&format!("/frameTree/frame/{key}"));
        found.and_then(Value::as_str).map(str::to_owned)
    };
    Ok(MainFrame {
        id: text("id").ok_or_else(failed)?,
        url: text("url").unwrap_or_default(),
        pdf: text("mimeType").as_deref() == Some("application/pdf"),
    })
}
/// The file a page shows, from the cache or asked for once more the way the
/// page would, with the person's own session for that site.
pub(super) fn load_again(w: &Webview, frame: &MainFrame, max_bytes: usize) -> Result<Vec<u8>> {
    const PIECE: usize = 1024 * 1024;
    let deadline = Instant::now() + Duration::from_secs(25);
    let loaded = call_cdp(
        w,
        "Network.loadNetworkResource",
        &json!({
            "frameId": frame.id,
            "url": frame.url,
            "options": {"disableCache": false, "includeCredentials": true},
        }),
        deadline,
        256 * 1024,
    )?;
    let found = loaded.pointer("/resource/success") == Some(&Value::Bool(true));
    let stream = loaded.pointer("/resource/stream").and_then(Value::as_str);
    let Some(stream) = stream.filter(|_| found) else {
        return Err(failed());
    };
    let mut bytes = Vec::new();
    let read = loop {
        let piece = call_cdp(
            w,
            "IO.read",
            &json!({"handle": stream, "size": PIECE}),
            deadline,
            PIECE * 2,
        );
        let Ok(piece) = piece else {
            break Err(failed());
        };
        let data = piece["data"].as_str().unwrap_or_default();
        if piece["base64Encoded"] == true {
            match STANDARD.decode(data) {
                Ok(more) => bytes.extend(more),
                Err(_) => break Err(failed()),
            }
        } else {
            bytes.extend(data.as_bytes());
        }
        if bytes.len() > max_bytes {
            break Err(AppError::CannotRead(Unread::LargePdf));
        }
        if piece["eof"] == true {
            break Ok(bytes);
        }
    };
    let close = json!({"handle": stream});
    let _ = call_cdp(
        w,
        "IO.close",
        &close,
        Instant::now() + Duration::from_secs(1),
        1024,
    );
    read
}
/// Runs an expression in a freshly created isolated world for the main frame
/// without enabling any DevTools domain or remote debugging port.
pub(super) fn eval_isolated(
    w: &Webview,
    expression: &str,
    timeout: Duration,
    eval_timeout_ms: u64,
    max_bytes: usize,
) -> Result<Value> {
    let deadline = Instant::now() + timeout;
    let frame_id = main_frame(w, timeout)?.id;
    let world = call_cdp(
        w,
        "Page.createIsolatedWorld",
        &json!({
            "frameId": frame_id,
            "worldName": "reader",
        }),
        deadline,
        16 * 1024,
    )?;
    let context_id = world
        .get("executionContextId")
        .and_then(Value::as_i64)
        .ok_or_else(failed)?;
    let evaluated = call_cdp(
        w,
        "Runtime.evaluate",
        &json!({
            "expression": expression,
            "contextId": context_id,
            "returnByValue": true,
            "awaitPromise": false,
            "timeout": eval_timeout_ms,
        }),
        deadline,
        max_bytes,
    )?;
    if evaluated.get("exceptionDetails").is_some() {
        return Err(failed());
    }
    Ok(evaluated
        .pointer("/result/value")
        .cloned()
        .unwrap_or(Value::Null))
}

/// A returning page takes two frames to draw. Waiting for a picture would take longer.
pub(crate) fn painted(w: &Webview) -> bool {
    const TWO_FRAMES: &str =
        "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(1))))";
    let params = json!({ "expression": TWO_FRAMES, "awaitPromise": true, "returnByValue": true });
    let deadline = Instant::now() + Duration::from_millis(250);
    call_cdp(w, "Runtime.evaluate", &params, deadline, 4096).is_ok()
}
