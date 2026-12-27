//! Pointing at a part of a page, to write a note about it for a build.
//!
//! The engine's own inspect mode does the pointing. While it is on, the pointer and its clicks
//! never reach the page, and what was chosen is told by the engine and not by a script. What
//! the part is gets read in an isolated world and is checked again here. The note itself is
//! written in Nagi's interface, so a page can neither see it nor send one.
use super::{read::strip_invisible, *};
use std::sync::LazyLock;

const WAIT: Duration = Duration::from_secs(4);
const WORLD: &str = "nagi_pick";
const MOST_REPLY: usize = 256 * 1024;
const MOST_PICTURE: usize = 12 * 1024 * 1024;
/// The longer side of a picture, in pixels. More tells an assistant nothing more.
const MOST_SIDE: f64 = 1600.0;
/// Around the part, so that it can be seen where it stands.
const MARGIN: f64 = 8.0;
/// How often a part is looked for again while its note is open.
const FOLLOW: Duration = Duration::from_millis(150);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PickMode {
    Element,
    /// Any rectangle, drawn with the pointer.
    Region,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PickStep {
    /// From nothing chosen, or again what is chosen.
    Here,
    Parent,
    Child,
    Next,
    Previous,
}
impl PickStep {
    fn word(self) -> &'static str {
        match self {
            Self::Here => "here",
            Self::Parent => "parent",
            Self::Child => "child",
            Self::Next => "next",
            Self::Previous => "previous",
        }
    }
}

/// In the page's own pixels until it goes out, and then in those of the pane.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct Spot {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}
impl Spot {
    fn sound(self) -> bool {
        [self.x, self.y, self.width, self.height]
            .iter()
            .all(|v| v.is_finite() && v.abs() < 1e7)
            && self.width >= 1.0
            && self.height >= 1.0
    }
    fn times(self, by: f64) -> Self {
        Self {
            x: self.x * by,
            y: self.y * by,
            width: self.width * by,
            height: self.height * by,
        }
    }
    /// What of it can be seen, with a little air. Nothing if it is off the page.
    fn within(self, width: f64, height: f64) -> Option<Self> {
        let (left, top) = ((self.x - MARGIN).max(0.0), (self.y - MARGIN).max(0.0));
        let right = (self.x + self.width + MARGIN).min(width);
        let bottom = (self.y + self.height + MARGIN).min(height);
        let seen = Self {
            x: left,
            y: top,
            width: right - left,
            height: bottom - top,
        };
        seen.sound().then_some(seen)
    }
}

/// What the script says. Every word of it is the page's.
#[derive(Debug, Deserialize)]
struct Told {
    name: String,
    selector: String,
    html: String,
    styles: String,
    text: String,
    spot: Spot,
    /// The whole element, also when only an area in it was drawn.
    whole: Spot,
    view: (f64, f64),
    /// Pixels of the screen for each of the page's, its zoom included.
    ratio: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Picked {
    tab_id: String,
    url: String,
    /// As a person would call it, such as "button.save".
    name: String,
    selector: String,
    html: String,
    styles: String,
    text: String,
    spot: Spot,
    /// A `data:` address.
    picture: Option<String>,
    region: bool,
}

fn short(text: &str, most: usize, lines: bool) -> String {
    strip_invisible(text, lines)
        .trim()
        .chars()
        .take(most)
        .collect()
}

/// Checks and shortens what came from the page.
fn settle(told: Told, tab: &str, url: &str, region: bool) -> Option<Picked> {
    if !told.spot.sound() || told.selector.trim().is_empty() {
        return None;
    }
    Some(Picked {
        tab_id: tab.into(),
        url: crate::notes::clean_source_url(url).ok()?,
        name: short(&told.name, 80, false),
        selector: short(&told.selector, 600, false),
        html: short(&told.html, 2_000, true),
        styles: short(&told.styles, 1_200, true),
        text: short(&told.text, 600, false),
        spot: told.spot,
        picture: None,
        region,
    })
}

/// One tab that is being pointed at.
struct Aim {
    instance: u64,
    /// The part chosen last.
    node: Option<i64>,
    /// Changes with every part, so that what follows one part knows when it is over.
    turn: u64,
}

/// The tabs being pointed at, by id.
#[derive(Default)]
struct Pointing {
    on: HashMap<String, Aim>,
    /// Pages that are listened to already. A page is listened to once, for as long as it lives.
    heard: HashMap<String, u64>,
}
static POINTING: LazyLock<Mutex<Pointing>> = LazyLock::new(Mutex::default);
fn pointing() -> MutexGuard<'static, Pointing> {
    POINTING.lock().unwrap_or_else(|e| e.into_inner())
}

fn next_turn() -> u64 {
    static TURN: AtomicU64 = AtomicU64::new(0);
    TURN.fetch_add(1, Ordering::Relaxed)
}

/// Amber lies well on light and dark pages alike, and is nobody's link colour.
fn amber(a: f64) -> Value {
    json!({"r": 224, "g": 150, "b": 30, "a": a})
}
fn look() -> Value {
    json!({
        "showInfo": false,
        "showExtensionLines": false,
        "contentColor": amber(0.22),
        "paddingColor": amber(0.22),
        "borderColor": amber(0.75),
    })
}

fn cdp(w: &Webview, method: &str, params: Value) -> Result<Value> {
    native::call_cdp(w, method, &params, Instant::now() + WAIT, MOST_REPLY)
}

fn aim(w: &Webview, mode: Option<PickMode>) -> Result<()> {
    let word = match mode {
        Some(PickMode::Element) => "searchForNode",
        Some(PickMode::Region) => "captureAreaScreenshot",
        None => "none",
    };
    let params = json!({"mode": word, "highlightConfig": look()});
    cdp(w, "Overlay.setInspectMode", params).map(|_| ())
}

/// The names a person would use come first. What is in fields never leaves the page.
const DESCRIBE: &str = r#"function (region) {
  let el = this.nodeType === 1 ? this : this.parentElement;
  if (!el) return null;
  const esc = s => CSS.escape(s);
  const said = s => String(s || '').replace(/\s+/g, ' ').trim();
  const one = (s, root) => { try { return root.querySelectorAll(s).length === 1; } catch { return false; } };
  const classes = el => [...el.classList]
    .filter(c => /^[a-z][a-z0-9_-]{1,40}$/i.test(c) && !/[0-9]{3,}|__[a-z0-9]{5,}$/i.test(c)).slice(0, 2);
  const label = el => el.localName + (el.id ? '#' + el.id : classes(el).map(c => '.' + c).join(''));
  const within = (el, root) => {
    const parts = [];
    for (let at = el; at && at.nodeType === 1; at = at.parentElement) {
      if (at.id && one('#' + esc(at.id), root)) { parts.unshift('#' + esc(at.id)); break; }
      let part = esc(at.localName);
      for (const key of ['data-testid', 'data-test', 'name', 'aria-label']) {
        const value = at.getAttribute(key);
        if (value && value.length < 60) {
          const named = `${part}[${key}=${JSON.stringify(value)}]`;
          if (one(named, root)) return [named, ...parts].join(' > ');
        }
      }
      part += classes(at).map(c => '.' + esc(c)).join('');
      if (one([part, ...parts].join(' > '), root)) { parts.unshift(part); break; }
      const same = [...(at.parentElement?.children || [])].filter(c => c.localName === at.localName);
      if (same.length > 1) part += `:nth-of-type(${same.indexOf(at) + 1})`;
      parts.unshift(part);
    }
    return parts.join(' > ');
  };
  let selector = '';
  for (let at = el; at;) {
    const root = at.getRootNode();
    selector = within(at, root) + (selector ? ' >>> ' + selector : '');
    at = root.host || null;
  }
  // In a document of its own nothing loads, and the page's own elements do not wake up.
  const copy = document.implementation.createHTMLDocument('').importNode(el, true);
  const all = [copy, ...copy.querySelectorAll('*')];
  for (const e of all) {
    if (e !== copy && /^(script|style|noscript|template|iframe)$/.test(e.localName)) { e.remove(); continue; }
    if (e.localName === 'textarea') e.textContent = '';
    for (const a of [...e.attributes]) {
      if (/^(value|nonce|srcdoc|integrity)$/.test(a.name) || /^on/.test(a.name)) e.removeAttribute(a.name);
      else if (a.value.length > 200) e.setAttribute(a.name, a.value.slice(0, 60) + '…');
    }
  }
  const css = getComputedStyle(el);
  const box = el.getBoundingClientRect();
  const styles = [`size: ${Math.round(box.width)} x ${Math.round(box.height)} px`];
  const usual = /^(none|normal|auto|static|visible|0px|rgba\(0, 0, 0, 0\)|start|row|nowrap|stretch|1|0)$/;
  for (const key of ['display', 'position', 'color', 'background-color', 'font-family', 'font-size',
    'font-weight', 'line-height', 'letter-spacing', 'text-align', 'margin', 'padding', 'border',
    'border-radius', 'box-shadow', 'opacity', 'gap', 'flex-direction', 'justify-content',
    'align-items', 'grid-template-columns', 'overflow', 'z-index']) {
    const value = said(css.getPropertyValue(key));
    if (value && !usual.test(value) && !/^0px none/.test(value)) styles.push(`${key}: ${value.slice(0, 160)}`);
  }
  const field = /^(input|textarea|select)$/.test(el.localName);
  const text = field ? said(el.getAttribute('placeholder') || el.getAttribute('aria-label')) : said(el.innerText);
  const spot = region || { x: box.x, y: box.y, width: box.width, height: box.height };
  return {
    name: label(el), selector, styles: styles.join('\n'), text: text.slice(0, 1200), spot,
    whole: { x: box.x, y: box.y, width: box.width, height: box.height },
    html: copy.outerHTML.slice(0, 4000), view: [innerWidth, innerHeight], ratio: devicePixelRatio,
  };
}"#;

const PLACE: &str = r#"function () {
  const box = this.getBoundingClientRect();
  return { x: box.x, y: box.y, width: box.width, height: box.height };
}"#;

/// The smallest part that has the whole rectangle in it.
const AROUND: &str = r#"function (spot) {
  let el = document.elementFromPoint(spot.x + spot.width / 2, spot.y + spot.height / 2) || document.body;
  const has = r => r.left <= spot.x + 2 && r.top <= spot.y + 2
    && r.right >= spot.x + spot.width - 2 && r.bottom >= spot.y + spot.height - 2;
  while (el.parentElement && el !== document.body && !has(el.getBoundingClientRect())) el = el.parentElement;
  return el;
}"#;

const STEP: &str = r#"function (to) {
  const seen = el => {
    if (!el || el.nodeType !== 1 || /^(script|style|link|meta|template|noscript|br)$/.test(el.localName)) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 1 && r.height >= 1 && getComputedStyle(el).visibility !== 'hidden';
  };
  const at = this && this.nodeType === 1 && this !== document.documentElement ? this : null;
  const first = document.activeElement !== document.body && seen(document.activeElement)
    ? document.activeElement
    : [...document.querySelectorAll('h1, main *, body *')].find(seen) || document.body;
  if (!at || !at.isConnected) return first;
  const beside = (el, key) => {
    for (let n = el; n && n !== document.body; n = n.parentElement)
      for (let s = n[key]; s; s = s[key]) if (seen(s)) return s;
    return null;
  };
  let next = at;
  if (to === 'parent') next = at.parentElement && at !== document.body ? at.parentElement : at;
  if (to === 'child') next = [...at.children].find(seen) || at;
  if (to === 'next') next = beside(at, 'nextElementSibling') || at;
  if (to === 'previous') next = beside(at, 'previousElementSibling') || at;
  next.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  return next;
}"#;

/// Calls one of the functions above on something in the page, in Nagi's own world there.
fn call_on(w: &Webview, on: &Value, function: &str, arg: Value, value: bool) -> Result<Value> {
    let params = json!({
        "objectId": on["objectId"], "functionDeclaration": function,
        "arguments": [{ "value": arg }], "returnByValue": value, "silent": true,
    });
    let reply = cdp(w, "Runtime.callFunctionOn", params)?;
    if reply.get("exceptionDetails").is_some() {
        return Err(failed());
    }
    Ok(reply["result"].clone())
}

/// The document as Nagi's own world sees it, where the page has changed nothing.
fn document(w: &Webview, world: i64) -> Result<Value> {
    let params = json!({"expression": "document", "contextId": world});
    Ok(cdp(w, "Runtime.evaluate", params)?["result"].clone())
}

fn resolve(w: &Webview, world: i64, node: i64) -> Result<Value> {
    let params = json!({"backendNodeId": node, "executionContextId": world});
    Ok(cdp(w, "DOM.resolveNode", params)?["object"].clone())
}

fn node_of(w: &Webview, object: &Value) -> Result<i64> {
    let found = cdp(
        w,
        "DOM.describeNode",
        json!({"objectId": object["objectId"]}),
    )?;
    let id = found.pointer("/node/backendNodeId").and_then(Value::as_i64);
    id.ok_or_else(failed)
}

/// Marks the part a note is written about. The engine drops the mark of a node as soon as the
/// pointer moves, and keeps this one.
///
/// It scales by the screen twice and by the page's zoom not at all, which `by` makes up for.
fn mark(w: &Webview, spot: Spot, by: f64) -> Result<()> {
    let Spot {
        x,
        y,
        width,
        height,
    } = spot.times(by);
    let (right, bottom) = (x + width, y + height);
    let params = json!({
        "quad": [x, y, right, y, right, bottom, x, bottom],
        "color": amber(0.18), "outlineColor": amber(0.9),
    });
    cdp(w, "Overlay.highlightQuad", params).map(|_| ())
}

/// Keeps the mark and the note at their part while the page moves under them.
fn follow(
    app: AppHandle,
    w: Webview,
    id: String,
    turn: u64,
    chosen: Value,
    from: (Spot, Spot, f64),
) {
    let (from, first, by) = from;
    let place = |w: &Webview| -> Result<Spot> {
        let told = call_on(w, &chosen, PLACE, Value::Null, true)?;
        serde_json::from_value(told["value"].clone()).map_err(|_| failed())
    };
    // A drawn rectangle stays where it is on the part around it.
    let mut last = first;
    loop {
        std::thread::sleep(FOLLOW);
        if pointing().on.get(&id).is_none_or(|on| on.turn != turn) {
            return;
        }
        let Ok(now) = place(&w) else { return };
        if now == last {
            continue;
        }
        last = now;
        let spot = Spot {
            x: from.x + now.x - first.x,
            y: from.y + now.y - first.y,
            width: (from.width + now.width - first.width).max(1.0),
            height: (from.height + now.height - first.height).max(1.0),
        };
        if pointing().on.get(&id).is_none_or(|on| on.turn != turn) || mark(&w, spot, by).is_err() {
            return;
        }
        let zoom = app
            .state::<Browser>()
            .pages()
            .get(&id)
            .map_or(1.0, |p| p.zoom);
        let moved = json!({"tabId": id, "spot": spot.times(zoom)});
        tell_about(&app, &id, "pick:moved", moved);
    }
}

/// Takes the picture without the marks on it.
fn photograph(w: &Webview, spot: Spot, view: (f64, f64)) -> Option<String> {
    let seen = spot.within(view.0, view.1)?;
    let _ = cdp(w, "Overlay.hideHighlight", json!({}));
    let metrics = cdp(w, "Page.getLayoutMetrics", json!({})).ok()?;
    let page = |key: &str| {
        let at = metrics.pointer(&format!("/cssVisualViewport/{key}"));
        at.and_then(Value::as_f64).unwrap_or(0.0)
    };
    let scale = (MOST_SIDE / seen.width.max(seen.height)).min(1.0);
    let clip = json!({
        "x": seen.x + page("pageX"), "y": seen.y + page("pageY"),
        "width": seen.width, "height": seen.height, "scale": scale,
    });
    let taken = native::call_cdp(
        w,
        "Page.captureScreenshot",
        &json!({"format": "png", "clip": clip}),
        Instant::now() + WAIT,
        MOST_PICTURE,
    );
    let data = taken.ok()?["data"].as_str()?.to_owned();
    Some(format!("data:image/png;base64,{data}"))
}

/// Reads what was chosen and tells the interface.
fn tell(app: &AppHandle, id: &str, instance: u64, node: i64, region: Option<Spot>) -> Result<()> {
    let w = view(app, id)?;
    let page = |b: &Browser| {
        let pages = b.pages();
        let page = pages.get(id).filter(|p| p.instance == instance);
        page.map(|p| (p.url.clone(), p.zoom))
    };
    let (url, zoom) = page(&app.state::<Browser>()).ok_or_else(missing)?;
    let world = native::isolated_world(&w, WORLD, Instant::now() + WAIT)?;
    let chosen = resolve(&w, world, node)?;
    let told = call_on(&w, &chosen, DESCRIBE, json!(region), true)?["value"].clone();
    let told: Told = serde_json::from_value(told).map_err(|_| failed())?;
    let (view, whole, by) = (
        told.view,
        told.whole,
        zoom * zoom / told.ratio.clamp(0.1, 20.0),
    );
    let mut picked = settle(told, id, &url, region.is_some()).ok_or_else(failed)?;
    picked.picture = photograph(&w, picked.spot, view);
    // It went elsewhere meanwhile, and this would be said of the wrong page.
    if page(&app.state::<Browser>()).is_none_or(|(now, _)| now != url) {
        return Err(AppError::PageChanged);
    }
    let spot = picked.spot;
    let turn = next_turn();
    match pointing().on.get_mut(id) {
        Some(on) => (on.node, on.turn) = (Some(node), turn),
        // It was ended while the page was read.
        None => return Ok(()),
    }
    let _ = mark(&w, spot, by);
    picked.spot = spot.times(zoom);
    tell_about(app, id, "pick:picked", picked);
    let (app, id) = (app.clone(), id.to_owned());
    std::thread::spawn(move || follow(app, w, id, turn, chosen, (spot, whole, by)));
    Ok(())
}

/// What the engine reports. Called on the window's thread, so the work goes to another.
pub(super) fn heard(app: &AppHandle, id: &str, instance: u64, event: native::Pointed) {
    let on = pointing()
        .on
        .get(id)
        .is_some_and(|on| on.instance == instance);
    if !on {
        return;
    }
    let (app, id) = (app.clone(), id.to_owned());
    std::thread::spawn(move || {
        let done = match event {
            native::Pointed::Left => {
                end(&app, &id);
                tell_about(&app, &id, "pick:ended", json!({ "tabId": id }));
                return;
            }
            native::Pointed::Node(node) => view(&app, &id)
                .and_then(|w| aim(&w, None))
                .and_then(|()| tell(&app, &id, instance, node, None)),
            native::Pointed::Area(at) => region(&app, &id, instance, &at),
        };
        if done.is_err() {
            tell_about(&app, &id, "pick:missed", json!({ "tabId": id }));
        }
    });
}

fn region(app: &AppHandle, id: &str, instance: u64, at: &Value) -> Result<()> {
    let w = view(app, id)?;
    aim(&w, None)?;
    let metrics = cdp(&w, "Page.getLayoutMetrics", json!({}))?;
    let zoom = app
        .state::<Browser>()
        .pages()
        .get(id)
        .map_or(1.0, |p| p.zoom);
    let scroll = |key: &str| {
        let at = metrics.pointer(&format!("/cssVisualViewport/{key}"));
        at.and_then(Value::as_f64).unwrap_or(0.0)
    };
    let mut spot: Spot = serde_json::from_value(at.clone()).map_err(|_| failed())?;
    // Told in pixels of the whole document, whatever its size on screen.
    spot = spot.times(1.0 / zoom);
    spot.x -= scroll("pageX");
    spot.y -= scroll("pageY");
    if !spot.sound() {
        return Err(failed());
    }
    let world = native::isolated_world(&w, WORLD, Instant::now() + WAIT)?;
    let around = call_on(&w, &document(&w, world)?, AROUND, json!(spot), false)?;
    let node = node_of(&w, &around)?;
    tell(app, id, instance, node, Some(spot))
}

fn end(app: &AppHandle, id: &str) {
    if pointing().on.remove(id).is_none() {
        return;
    }
    if let Ok(w) = view(app, id) {
        let _ = aim(&w, None);
        let _ = cdp(&w, "Overlay.hideHighlight", json!({}));
        let _ = cdp(&w, "Overlay.disable", json!({}));
        let _ = cdp(&w, "DOM.disable", json!({}));
    }
}

/// The page that is on screen in the window that asks.
fn shown(app: &AppHandle, window: &Window, id: &str) -> Result<(Webview, u64)> {
    if window_of(app, id) != window.label() {
        return Err(missing());
    }
    let state = app.state::<Browser>();
    let instance = {
        let pages = state.pages();
        let page = pages.get(id).filter(|p| p.hidden.is_none());
        let page = page.ok_or_else(missing)?;
        if page.warning || page.pdf {
            return Err(AppError::Unavailable(
                "Parts of this page can't be picked.".into(),
            ));
        }
        page.instance
    };
    Ok((view(app, id)?, instance))
}

/// Turns pointing on, or goes on with it after a part was chosen.
#[tauri::command(async)]
pub fn pick_start(app: AppHandle, window: Window, id: String, mode: PickMode) -> Result<()> {
    let (w, instance) = shown(&app, &window, &id)?;
    let new = {
        let mut all = pointing();
        let aim = Aim {
            instance,
            node: None,
            turn: next_turn(),
        };
        all.on.insert(id.clone(), aim);
        all.heard.insert(id.clone(), instance) != Some(instance)
    };
    let begun = (|| {
        if new {
            native::listen_pointed(&w, app.clone(), id.clone(), instance)?;
        }
        cdp(&w, "DOM.enable", json!({}))?;
        cdp(&w, "Overlay.enable", json!({}))?;
        let _ = cdp(&w, "Overlay.hideHighlight", json!({}));
        aim(&w, Some(mode))
    })();
    begun.inspect_err(|_| end(&app, &id))
}

#[tauri::command(async)]
pub fn pick_end(app: AppHandle, id: String) -> Result<()> {
    end(&app, &id);
    Ok(())
}

/// Chooses by key: from what is chosen now to what is around, in or beside it.
#[tauri::command(async)]
pub fn pick_step(app: AppHandle, window: Window, id: String, to: PickStep) -> Result<()> {
    let (w, instance) = shown(&app, &window, &id)?;
    let last = pointing().on.get(&id).and_then(|on| on.node);
    let world = native::isolated_world(&w, WORLD, Instant::now() + WAIT)?;
    // What was chosen may be gone from the page by now.
    let from = last.and_then(|node| resolve(&w, world, node).ok());
    let from = from.map_or_else(|| document(&w, world), Ok)?;
    let next = call_on(&w, &from, STEP, json!(to.word()), false)?;
    let node = node_of(&w, &next)?;
    aim(&w, None)?;
    tell(&app, &id, instance, node, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn told() -> Told {
        Told {
            name: "button.save".into(),
            selector: "#form > button".into(),
            html: "<button>Save</button>".into(),
            styles: "color: rgb(0, 0, 0)".into(),
            text: "Save".into(),
            spot: Spot {
                x: 10.0,
                y: 20.0,
                width: 80.0,
                height: 30.0,
            },
            whole: Spot::default(),
            view: (800.0, 600.0),
            ratio: 1.25,
        }
    }

    #[test]
    fn what_a_page_says_of_itself_is_cut_and_cleaned() {
        let mut long = told();
        long.html = "x".repeat(9_000);
        long.text = "Save\u{202E}\u{200B} it".into();
        long.selector = "y".repeat(900);
        let picked = settle(long, "t", "https://a:b@example.com/?token=1", false).unwrap();
        assert_eq!(picked.html.len(), 2_000);
        assert_eq!(picked.selector.len(), 600);
        assert_eq!(picked.text, "Save it");
        assert!(!picked.url.contains("a:b"), "{}", picked.url);
    }

    #[test]
    fn a_part_without_a_place_or_a_name_is_none() {
        let mut flat = told();
        flat.spot.height = 0.0;
        assert_eq!(settle(flat, "t", "https://example.com/", false), None);
        let mut odd = told();
        odd.spot.x = f64::NAN;
        assert_eq!(settle(odd, "t", "https://example.com/", false), None);
        let mut nameless = told();
        nameless.selector = " ".into();
        assert_eq!(settle(nameless, "t", "https://example.com/", false), None);
    }

    #[test]
    fn a_picture_shows_what_can_be_seen_of_the_part() {
        let spot = |x, y, width, height| Spot {
            x,
            y,
            width,
            height,
        };
        let seen = spot(-40.0, 500.0, 200.0, 400.0).within(800.0, 600.0);
        assert_eq!(seen, Some(spot(0.0, 492.0, 168.0, 108.0)));
        assert_eq!(spot(0.0, 900.0, 50.0, 50.0).within(800.0, 600.0), None);
    }
}
