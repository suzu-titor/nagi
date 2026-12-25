//! On-demand page capture (`browser_read`) and passage reveal (`browser_reveal`).
//! Scripts run in an isolated DevTools world and every reply is re-validated in Rust.
use super::*;
use crate::{notes::NoteSource, store::new_id};

pub(super) const MAX_BLOCKS: usize = 1_200;
pub(super) const MAX_TOTAL_CHARS: usize = 120_000;
pub(super) const MAX_BLOCK_CHARS: usize = 8_000;
pub(super) const MAX_TITLE_CHARS: usize = 512;
const MAX_REVEAL_NEEDLE_CHARS: usize = 300;
const READ_MAX_BYTES: usize = 2 * 1024 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(4);
const READ_EVAL_TIMEOUT_MS: u64 = 2_500;
const REVEAL_MAX_BYTES: usize = 8_192;
const REVEAL_TIMEOUT: Duration = Duration::from_secs(3);
const REVEAL_EVAL_TIMEOUT_MS: u64 = 2_000;
const REVEAL_TTL: Duration = Duration::from_secs(12);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReadScope {
    Page,
    Selection,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BlockKind {
    Heading,
    Paragraph,
    List,
    Quote,
    Code,
    Table,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageBlock {
    pub id: String,
    pub kind: BlockKind,
    pub level: Option<u8>,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageOmitted {
    pub truncated: bool,
    pub frames: usize,
    pub fields: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageCapture {
    pub id: String,
    pub tab_id: String,
    pub scope: ReadScope,
    pub source: NoteSource,
    pub blocks: Vec<PageBlock>,
    pub characters: usize,
    pub omitted: PageOmitted,
}

impl PageCapture {
    /// The words alone, block by block, and whether some had to go.
    pub(super) fn as_text(&self, most: usize) -> (String, bool) {
        let blocks: Vec<_> = self.blocks.iter().map(|b| b.text.as_str()).collect();
        let whole = blocks.join("\n\n");
        match whole.char_indices().nth(most) {
            Some((end, _)) => (whole[..end].into(), true),
            None => (whole, false),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RevealStatus {
    Shown,
    Changed,
    /// Open in a tab that is not on screen, where it cannot be searched.
    Hidden,
    NotOpen,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevealResult {
    pub status: RevealStatus,
    pub tab_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ReadBinding {
    pub instance: u64,
    pub navigation: u64,
    pub url: String,
    pub workspace_id: String,
}

pub(super) struct TabCandidate<'a> {
    pub id: &'a str,
    pub workspace_id: &'a str,
    pub live: bool,
    pub url: &'a str,
}

fn not_live() -> AppError {
    AppError::Unavailable("Open this tab first before reading it.".into())
}

fn bad_reply() -> AppError {
    AppError::Unavailable("The page returned data Nagi could not read.".into())
}

/// Ensures the tab did not navigate, reload, pushState, close, or lose its
/// active workspace while a read script was running.
pub(super) fn verify_binding(
    before: &ReadBinding,
    after: Option<&ReadBinding>,
    active_workspace: Option<&str>,
) -> Result<()> {
    let Some(after) = after else {
        return Err(AppError::PageChanged);
    };
    if active_workspace != Some(before.workspace_id.as_str()) || after != before {
        return Err(AppError::PageChanged);
    }
    Ok(())
}

/// Chooses a live tab in `workspace_id` whose cleaned URL equals `target_url`,
/// preferring `preferred_tab_id`.
pub(super) fn pick_reveal_tab<'a>(
    candidates: &[TabCandidate<'a>],
    workspace_id: &str,
    preferred_tab_id: Option<&str>,
    target_url: &str,
) -> Option<&'a str> {
    let wanted = crate::notes::clean_source_url(target_url).ok()?;
    let matches = |c: &TabCandidate<'a>| {
        c.workspace_id == workspace_id
            && c.live
            && crate::notes::clean_source_url(c.url).ok().as_deref() == Some(wanted.as_str())
    };
    if let Some(pref) = preferred_tab_id {
        if let Some(c) = candidates.iter().find(|c| c.id == pref && matches(c)) {
            return Some(c.id);
        }
    }
    candidates.iter().find(|c| matches(c)).map(|c| c.id)
}

/// Splits a cited block into ordered text pieces for reveal, removing list `- `
/// markers and table ` | ` separators while capping total length at 300 chars.
pub(super) fn reveal_pieces(text: &str) -> Vec<String> {
    let mut pieces = Vec::new();
    let mut budget = MAX_REVEAL_NEEDLE_CHARS;
    for raw_line in text.lines() {
        if budget == 0 {
            break;
        }
        let trimmed = raw_line.trim();
        let line = trimmed.strip_prefix("- ").unwrap_or(trimmed);
        for part in line.split(" | ") {
            if budget == 0 {
                break;
            }
            let clean = collapse_ws(&strip_invisible(part, false));
            if clean.is_empty() {
                continue;
            }
            let take: String = clean.chars().take(budget).collect();
            let taken = take.chars().count();
            if taken > 0 {
                budget = budget.saturating_sub(taken);
                pieces.push(take);
            }
        }
    }
    pieces
}

/// Drops control characters, Unicode tag characters (U+E0000..=U+E007F),
/// bidi overrides/isolates, and other zero-width formatting characters that
/// cannot be seen by a reader.
fn is_dropped_char(c: char) -> bool {
    c.is_control()
        || matches!(
            c,
            '\u{00AD}'
                | '\u{034F}'
                | '\u{061C}'
                | '\u{180E}'
                | '\u{200B}'
                | '\u{200E}'..='\u{200F}'
                | '\u{202A}'..='\u{202E}'
                | '\u{2060}'..='\u{206F}'
                | '\u{FEFF}'
                | '\u{FFF9}'..='\u{FFFB}'
                | '\u{E0000}'..='\u{E007F}'
        )
}

fn strip_invisible(s: &str, keep_newlines: bool) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            out.push(if keep_newlines { '\n' } else { ' ' });
        } else if c == '\n' {
            out.push(if keep_newlines { '\n' } else { ' ' });
        } else if c == '\t' {
            out.push(if keep_newlines { '\t' } else { ' ' });
        } else if is_dropped_char(c) {
            continue;
        } else {
            out.push(c);
        }
    }
    out
}

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn normalize_block_text(kind: BlockKind, raw: &str) -> String {
    match kind {
        BlockKind::Code => {
            let cleaned = strip_invisible(raw, true);
            let trimmed = cleaned.trim_matches('\n');
            if trimmed.trim().is_empty() {
                String::new()
            } else {
                trimmed.to_owned()
            }
        }
        BlockKind::Heading | BlockKind::Paragraph => collapse_ws(&strip_invisible(raw, false)),
        BlockKind::List | BlockKind::Quote | BlockKind::Table => strip_invisible(raw, true)
            .split('\n')
            .map(collapse_ws)
            .filter(|line| !line.is_empty())
            .collect::<Vec<_>>()
            .join("\n"),
    }
}

/// Splits `s` so the returned head has at most `max_chars` Unicode scalars,
/// preferring a clean break near the end when `s` exceeds `max_chars`.
fn split_head(s: &str, max_chars: usize, kind: BlockKind) -> (&str, &str) {
    let mut byte_end = s.len();
    for (count, (idx, _)) in s.char_indices().enumerate() {
        if count == max_chars {
            byte_end = idx;
            break;
        }
    }
    if byte_end == s.len() {
        return (s, "");
    }
    let slice = &s[..byte_end];
    let mut min_keep = byte_end.saturating_sub(512);
    while min_keep < byte_end && !slice.is_char_boundary(min_keep) {
        min_keep += 1;
    }
    let break_at = slice[min_keep..]
        .rfind('\n')
        .map(|i| min_keep + i)
        .or_else(|| {
            if kind != BlockKind::Code {
                slice[min_keep..].rfind(' ').map(|i| min_keep + i)
            } else {
                None
            }
        });
    if let Some(pos) = break_at.filter(|&p| p > 0) {
        let tail = s[pos..].trim_start_matches(['\n', ' ']);
        (&s[..pos], tail)
    } else {
        (slice, &s[byte_end..])
    }
}

fn parse_kind(raw: &str) -> Option<BlockKind> {
    match raw {
        "heading" => Some(BlockKind::Heading),
        "paragraph" => Some(BlockKind::Paragraph),
        "list" => Some(BlockKind::List),
        "quote" => Some(BlockKind::Quote),
        "code" => Some(BlockKind::Code),
        "table" => Some(BlockKind::Table),
        _ => None,
    }
}

fn parse_count(obj: &serde_json::Map<String, Value>, key: &str) -> Result<usize> {
    match obj.get(key) {
        None => Ok(0),
        Some(v) => v
            .as_u64()
            .map(|n| n.min(1_000_000) as usize)
            .ok_or_else(bad_reply),
    }
}

/// Validates and re-caps an untrusted JSON reply from the page script.
/// Block IDs are always assigned sequentially by Rust ("p1", "p2", ...).
pub(super) fn validate_capture(
    raw: Value,
    tab_id: &str,
    scope: ReadScope,
    mut source: NoteSource,
) -> Result<Option<PageCapture>> {
    source.title = collapse_ws(&strip_invisible(&source.title, false))
        .chars()
        .take(MAX_TITLE_CHARS)
        .collect();
    let obj = raw.as_object().ok_or_else(bad_reply)?;
    let status = obj
        .get("status")
        .and_then(Value::as_str)
        .ok_or_else(bad_reply)?;
    match status {
        "unreadable" => return Err(AppError::Unreadable),
        "empty" => {
            return match scope {
                ReadScope::Selection => Ok(None),
                ReadScope::Page => Err(AppError::Unreadable),
            };
        }
        "ok" => {}
        _ => return Err(bad_reply()),
    }

    let raw_blocks = obj
        .get("blocks")
        .and_then(Value::as_array)
        .ok_or_else(bad_reply)?;
    let mut truncated = match obj.get("truncated") {
        None => false,
        Some(v) => v.as_bool().ok_or_else(bad_reply)?,
    };
    let frames = parse_count(obj, "frames")?;
    let fields = parse_count(obj, "fields")?;

    let mut blocks = Vec::new();
    let mut total_chars = 0usize;

    'outer: for item in raw_blocks {
        let entry = item.as_object().ok_or_else(bad_reply)?;
        let kind_str = entry
            .get("kind")
            .and_then(Value::as_str)
            .ok_or_else(bad_reply)?;
        let kind = parse_kind(kind_str).ok_or_else(bad_reply)?;
        let level = match kind {
            BlockKind::Heading => {
                let n = entry
                    .get("level")
                    .and_then(Value::as_u64)
                    .filter(|&n| (1..=6).contains(&n))
                    .ok_or_else(bad_reply)?;
                Some(n as u8)
            }
            _ => None,
        };
        let raw_text = entry
            .get("text")
            .and_then(Value::as_str)
            .ok_or_else(bad_reply)?;
        let normalized = normalize_block_text(kind, raw_text);
        if normalized.is_empty() {
            continue;
        }

        let mut rest = normalized.as_str();
        while !rest.is_empty() {
            if blocks.len() >= MAX_BLOCKS || total_chars >= MAX_TOTAL_CHARS {
                truncated = true;
                break 'outer;
            }
            let remaining_total = MAX_TOTAL_CHARS - total_chars;
            let limit = remaining_total.min(MAX_BLOCK_CHARS);
            let (head, tail) = split_head(rest, limit, kind);
            let chunk = if kind == BlockKind::Code {
                head.trim_matches('\n')
            } else {
                head.trim()
            };
            if !chunk.is_empty() {
                let chars = chunk.chars().count();
                total_chars += chars;
                let id = format!("p{}", blocks.len() + 1);
                blocks.push(PageBlock {
                    id,
                    kind,
                    level,
                    text: chunk.to_owned(),
                });
            }
            rest = tail;
            if !rest.is_empty() && (blocks.len() >= MAX_BLOCKS || total_chars >= MAX_TOTAL_CHARS) {
                truncated = true;
                break 'outer;
            }
        }
    }

    if blocks.is_empty() {
        return match scope {
            ReadScope::Selection => Ok(None),
            ReadScope::Page => Err(AppError::Unreadable),
        };
    }

    Ok(Some(PageCapture {
        id: new_id(),
        tab_id: tab_id.to_owned(),
        scope,
        source,
        blocks,
        characters: total_chars,
        omitted: PageOmitted {
            truncated,
            frames,
            fields,
        },
    }))
}

/// Shared by the scripts below, which run apart from the page's own scripts.
/// The page still decides what the document looks like, and a field in a form,
/// or an image in the document, hides the built-in property that has its name.
/// So every property is read with the browser's own getter.
const DOM_JS: &str = r#"
  const field = (type, key) => {
    const { get } = Object.getOwnPropertyDescriptor(type.prototype, key);
    return node => { try { return get.call(node); } catch { return undefined; } };
  };
  const method = (type, key) => {
    const run = type.prototype[key];
    return (node, ...args) => { try { return run.apply(node, args); } catch { return undefined; } };
  };
  const typeOf = field(Node, 'nodeType');
  const valueOf = field(Node, 'nodeValue');
  const nodesOf = field(Node, 'childNodes');
  const parentOf = field(Node, 'parentElement');
  const rootOf = method(Node, 'getRootNode');
  const tagOf = field(Element, 'localName');
  const elementsOf = field(Element, 'children');
  const shadowOf = field(Element, 'shadowRoot');
  const hostOf = field(ShadowRoot, 'host');
  const slotted = method(HTMLSlotElement, 'assignedNodes');
  const attribute = method(Element, 'getAttribute');
  const isHiddenAttr = field(HTMLElement, 'hidden');
  const isEditable = field(HTMLElement, 'isContentEditable');
  const isShown = method(Element, 'checkVisibility');
  const boxOf = method(Element, 'getBoundingClientRect');
  const scrolledX = field(Element, 'scrollLeft');
  const scrolledY = field(Element, 'scrollTop');
  const fullWidth = field(Element, 'scrollWidth');
  const fullHeight = field(Element, 'scrollHeight');
  const viewWidth = field(Element, 'clientWidth');
  const viewHeight = field(Element, 'clientHeight');
  const scrollBox = method(Element, 'scrollTo');
  const newRange = () => new Range();
  const up = node => parentOf(node) || hostOf(rootOf(node)) || null;
  const doc = {
    body: field(Document, 'body')(document),
    root: field(Document, 'documentElement')(document),
    active: field(Document, 'activeElement')(document),
    contentType: field(Document, 'contentType')(document),
  };

  // Text weaker than this cannot be read.
  const FAINT = 0.15;
  const strengths = new WeakMap();
  const strengthOf = el => {
    const known = strengths.get(el);
    if (known !== undefined) return known;
    const cs = getComputedStyle(el);
    let own = parseFloat(cs.opacity);
    if (Number.isNaN(own)) own = 1;
    for (const m of (cs.filter || '').matchAll(/opacity\(([\d.]+)(%?)\)/g)) {
      own *= parseFloat(m[1]) / (m[2] ? 100 : 1);
    }
    const parent = up(el);
    const all = parent ? own * strengthOf(parent) : own;
    strengths.set(el, all);
    return all;
  };

  const isClipPathHidden = (cp, r) => {
    if (!cp || cp === 'none') return false;
    const s = cp.trim();
    const toPx = (tok, dim) => {
      if (!tok) return NaN;
      const v = parseFloat(tok);
      if (Number.isNaN(v)) return NaN;
      return tok.endsWith('%') ? (v / 100) * dim : v;
    };
    let m;
    if ((m = s.match(/^inset\(([^)]+)\)/))) {
      const vals = m[1].split(/\s+round\s+/)[0].trim().split(/\s+/);
      if (vals.length >= 1 && vals.length <= 4) {
        const t = toPx(vals[0], r.height);
        const ri = toPx(vals[1] ?? vals[0], r.width);
        const b = toPx(vals[2] ?? vals[0], r.height);
        const l = toPx(vals[3] ?? vals[1] ?? vals[0], r.width);
        if ([t, ri, b, l].every(x => !Number.isNaN(x))) {
          if (r.height - t - b <= 1 || r.width - l - ri <= 1) return true;
        }
      }
    } else if ((m = s.match(/^circle\(([^)]+)\)/))) {
      const rad = toPx(m[1].trim().split(/\s+/)[0], Math.hypot(r.width, r.height) / Math.SQRT2);
      if (!Number.isNaN(rad) && rad <= 0.5) return true;
    } else if ((m = s.match(/^ellipse\(([^)]+)\)/))) {
      const toks = m[1].trim().split(/\s+/);
      const rx = toPx(toks[0], r.width);
      const ry = toPx(toks[1] ?? toks[0], r.height);
      if ((!Number.isNaN(rx) && rx <= 0.5) || (!Number.isNaN(ry) && ry <= 0.5)) return true;
    } else if ((m = s.match(/^polygon\(([^)]+)\)/))) {
      const pts = m[1].split(',').map(p => p.trim().split(/\s+/)).filter(p => p.length >= 2);
      if (pts.length === 0) return true;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of pts) {
        const x = toPx(p[0], r.width);
        const y = toPx(p[1], r.height);
        if (Number.isNaN(x) || Number.isNaN(y)) return false;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      if (maxX - minX <= 1 || maxY - minY <= 1) return true;
    } else if ((m = s.match(/^rect\(([^)]+)\)/))) {
      const toks = m[1].split(/\s+round\s+/)[0].trim().split(/[\s,]+/);
      if (toks.length === 4) {
        const t = toPx(toks[0], r.height);
        const ri = toPx(toks[1], r.width);
        const b = toPx(toks[2], r.height);
        const l = toPx(toks[3], r.width);
        if ([t, ri, b, l].every(x => !Number.isNaN(x)) && (b - t <= 1 || ri - l <= 1)) return true;
      }
    } else if ((m = s.match(/^xywh\(([^)]+)\)/))) {
      const toks = m[1].split(/\s+round\s+/)[0].trim().split(/\s+/);
      if (toks.length === 4) {
        const w = toPx(toks[2], r.width);
        const h = toPx(toks[3], r.height);
        if ((!Number.isNaN(w) && w <= 1) || (!Number.isNaN(h) && h <= 1)) return true;
      }
    } else if (/^path\(\s*["']\s*["']\s*\)/.test(s)) {
      return true;
    }
    return false;
  };

  const isClippedHidden = (el, cs) => {
    const clip = cs.clip;
    if (clip && clip !== 'auto') {
      const m = clip.match(/rect\(([^)]+)\)/);
      if (m) {
        const n = m[1].split(/[\s,]+/).map(v => parseFloat(v));
        if (n.length === 4 && n.every(x => !Number.isNaN(x))) {
          if (n[2] <= n[0] || n[1] <= n[3]) return true;
        }
      }
    }
    const r = boxOf(el);
    if (cs.clipPath && cs.clipPath !== 'none' && isClipPathHidden(cs.clipPath, r)) {
      return true;
    }
    if (cs.display !== 'inline') {
      const ov = cs.overflow;
      const ovX = cs.overflowX;
      const ovY = cs.overflowY;
      const clipsX = ov === 'hidden' || ov === 'clip' || ovX === 'hidden' || ovX === 'clip';
      const clipsY = ov === 'hidden' || ov === 'clip' || ovY === 'hidden' || ovY === 'clip';
      if (clipsX || clipsY) {
        if ((clipsX && r.width <= 3) || (clipsY && r.height <= 3)) return true;
      }
    }
    if (cs.transform && cs.transform !== 'none' && r.width <= 1 && r.height <= 1) {
      return true;
    }
    return false;
  };

  const isHidden = el => {
    if (isHiddenAttr(el)) return true;
    if (attribute(el, 'aria-hidden') === 'true') return true;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') {
      return true;
    }
    if (strengthOf(el) < FAINT) return true;
    if (cs.display !== 'contents') {
      if (!isShown(el, {
        opacityProperty: true,
        visibilityProperty: true,
        contentVisibilityAuto: false,
      })) {
        return true;
      }
      if (isClippedHidden(el, cs)) return true;
    }
    return false;
  };

  // What the browser draws inside an element: its slots, its shadow tree or its nodes.
  const childList = el => {
    if (tagOf(el) === 'details' && !el.open) {
      return [...elementsOf(el)].filter(ch => tagOf(ch) === 'summary').slice(0, 1);
    }
    const assigned = tagOf(el) === 'slot' && slotted(el, { flatten: true });
    if (assigned && assigned.length > 0) return assigned;
    return nodesOf(shadowOf(el) || el);
  };
"#;

fn with_dom(js: &str) -> String {
    format!("(() => {{ {DOM_JS} return {js}; }})()")
}

const READ_FN: &str = r#"function(scope) {
  try {
    const ct = String(doc.contentType || '').toLowerCase();
    if (ct !== 'text/html' && ct !== 'application/xhtml+xml') {
      return { status: 'unreadable' };
    }
    if (!doc.body) {
      return { status: 'unreadable' };
    }

    const MAX_BLOCKS = 1200;
    const MAX_TOTAL = 120000;
    const MAX_BLOCK = 8000;
    const DEADLINE = performance.now() + 1500;
    const SKIP_TAGS = new Set(
      scope === 'page'
        ? ['script', 'style', 'noscript', 'template', 'nav', 'video', 'audio', 'canvas', 'applet', 'map']
        : ['script', 'style', 'noscript', 'template', 'video', 'audio', 'canvas', 'applet', 'map']
    );
    const FRAME_TAGS = new Set(['iframe', 'frame', 'object', 'embed']);
    const FORM_TAGS = new Set(['input', 'textarea', 'select', 'option', 'button']);
    const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
    const BLOCK_TAGS = new Set([
      'p', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside',
      'figure', 'figcaption', 'dl', 'dt', 'dd', 'details', 'summary', 'address',
      'hgroup', 'search', 'hr', 'fieldset', 'legend', 'form', 'center', 'caption',
    ]);

    const isFormControl = el => FORM_TAGS.has(tagOf(el)) || !!isEditable(el);

    const parseRgba = s => {
      const m = s.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)/);
      if (!m) return null;
      return [
        parseFloat(m[1]),
        parseFloat(m[2]),
        parseFloat(m[3]),
        m[4] === undefined ? 1 : parseFloat(m[4]),
      ];
    };

    // Red, green and blue up to 255, and how solid it is. Any way of writing it.
    const colours = new Map();
    let pixel = null;
    const colour = s => {
      if (!s) return null;
      if (!colours.has(s)) {
        let found = parseRgba(s);
        if (!found && CSS.supports('color', s)) {
          pixel ||= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
          pixel.clearRect(0, 0, 1, 1);
          pixel.fillStyle = s;
          pixel.fillRect(0, 0, 1, 1);
          const [red, green, blue, solid] = pixel.getImageData(0, 0, 1, 1).data;
          found = [red, green, blue, solid / 255];
        }
        colours.set(s, found);
      }
      return colours.get(s);
    };

    // Letters can be drawn by an outline, or by a background cut to their shape.
    const isPaintedOtherwise = (el, cs) => {
      if (parseFloat(cs.webkitTextStrokeWidth) > 0
          && (colour(cs.webkitTextStrokeColor) || [])[3] >= FAINT) {
        return true;
      }
      for (let cur = el; cur; cur = up(cur)) {
        const c = cur === el ? cs : getComputedStyle(cur);
        if (!/\btext\b/.test(c.backgroundClip || c.webkitBackgroundClip || '')) continue;
        if (c.backgroundImage !== 'none' || (colour(c.backgroundColor) || [])[3] >= FAINT) return true;
      }
      return false;
    };

    const docDark = !!(
      window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: dark)').matches &&
      /\bdark\b/.test((getComputedStyle(doc.root).colorScheme || ''))
    );

    const isColorHidden = (el, cs) => {
      const fg = colour(cs.webkitTextFillColor || cs.color);
      if (!fg) return false;
      if (fg[3] * strengthOf(el) < FAINT) return true;
      if (cs.textShadow && cs.textShadow !== 'none') return false;
      let bg = null;
      let cur = el;
      while (cur && typeOf(cur) === 1) {
        const c = cur === el ? cs : getComputedStyle(cur);
        if (c.backgroundImage && c.backgroundImage !== 'none') return false;
        const p = colour(c.backgroundColor);
        if (p && p[3] >= 0.9) { bg = p; break; }
        cur = up(cur);
      }
      if (!bg) {
        if (docDark) return false;
        bg = [255, 255, 255, 1];
      }
      return [0, 1, 2].every(i => Math.abs(fg[i] - bg[i]) <= 12);
    };

    const isBlockElement = el => {
      const tag = tagOf(el);
      if (BLOCK_TAGS.has(tag) || HEADING_TAGS.has(tag) || tag === 'pre'
          || tag === 'blockquote' || tag === 'ul' || tag === 'ol' || tag === 'table') {
        return true;
      }
      const d = getComputedStyle(el).display;
      return d !== 'contents' && !d.startsWith('inline') && !d.startsWith('ruby');
    };

    const docBounds = () => {
      const de = doc.root;
      const b = doc.body;
      return {
        right: Math.max(de ? fullWidth(de) : 0, b ? fullWidth(b) : 0, window.innerWidth || 0),
        bottom: Math.max(de ? fullHeight(de) : 0, b ? fullHeight(b) : 0, window.innerHeight || 0),
      };
    };

    const hasScrollableAncestor = (el, dir) => {
      let cur = el;
      while (cur && cur !== doc.body && cur !== doc.root) {
        if (typeOf(cur) === 1) {
          const cs = getComputedStyle(cur);
          if (dir === 'left' && scrolledX(cur) > 0) return true;
          if (dir === 'top' && scrolledY(cur) > 0) return true;
          if (dir === 'right' && (cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowX === 'overlay') && fullWidth(cur) > viewWidth(cur) + 1) return true;
          if (dir === 'bottom' && (cs.overflowY === 'auto' || cs.overflowY === 'scroll' || cs.overflowY === 'overlay') && fullHeight(cur) > viewHeight(cur) + 1) return true;
        }
        cur = up(cur);
      }
      return false;
    };

    const bounds = docBounds();
    const textRange = newRange();

    const isTextDrawn = (tn, ownerEl) => {
      const val = valueOf(tn) || '';
      if (!val) return false;
      if (!val.trim()) return true;
      if (ownerEl) {
        const cs = getComputedStyle(ownerEl);
        if (parseFloat(cs.fontSize) < 1) return false;
        if (isColorHidden(ownerEl, cs) && !isPaintedOtherwise(ownerEl, cs)) return false;
      }
      textRange.selectNodeContents(tn);
      const rects = textRange.getClientRects();
      if (!rects || rects.length === 0) return false;
      const sx = window.scrollX || 0;
      const sy = window.scrollY || 0;
      for (let i = 0; i < rects.length; i++) {
        const r = rects[i];
        if (r.width <= 1 || r.height <= 3) continue;
        const left = r.left + sx;
        const right = r.right + sx;
        const top = r.top + sy;
        const bottom = r.bottom + sy;
        if (right <= 0 && !hasScrollableAncestor(ownerEl, 'left')) continue;
        if (bottom <= 0 && !hasScrollableAncestor(ownerEl, 'top')) continue;
        if (left >= bounds.right && !hasScrollableAncestor(ownerEl, 'right')) continue;
        if (top >= bounds.bottom && !hasScrollableAncestor(ownerEl, 'bottom')) continue;
        return true;
      }
      return false;
    };

    const collapseWs = s => s.replace(/\s+/g, ' ').trim();

    let ranges = null;
    let hadNonFormSelection = false;
    if (scope === 'selection') {
      const sel = window.getSelection ? window.getSelection() : null;
      const active = doc.active;
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        if (active && FRAME_TAGS.has(tagOf(active))) {
          return { status: 'unreadable' };
        }
        return { status: 'empty' };
      }
      if (active && (tagOf(active) === 'input' || tagOf(active) === 'textarea')) {
        if (!sel.toString()) return { status: 'empty' };
      }
      ranges = [];
      for (let i = 0; i < sel.rangeCount; i++) {
        const r = sel.getRangeAt(i);
        if (r.collapsed) continue;
        const anc = r.commonAncestorContainer;
        const ancEl = typeOf(anc) === 1 ? anc : parentOf(anc);
        let inForm = false;
        if (ancEl) {
          let cur = ancEl;
          while (cur && cur !== doc.root) {
            if (isFormControl(cur)) { inForm = true; break; }
            cur = up(cur);
          }
        }
        if (inForm) continue;
        // A range selecting solely around an input/textarea/button is a form selection.
        if (ancEl && r.startContainer === ancEl && r.endContainer === ancEl
            && r.endOffset === r.startOffset + 1) {
          const single = nodesOf(ancEl)[r.startOffset];
          if (single && typeOf(single) === 1 && isFormControl(single)) continue;
        }
        ranges.push(r);
      }
      if (ranges.length === 0) {
        return { status: 'empty' };
      }
      hadNonFormSelection = true;
    }

    const intersectsSelection = node => {
      if (!ranges) return true;
      const root = rootOf(node);
      for (const r of ranges) {
        const rRoot = rootOf(r.commonAncestorContainer);
        if (rRoot === root) {
          try { if (r.intersectsNode(node)) return true; } catch {}
        } else if (typeOf(node) === 1 && shadowOf(node)) {
          let host = hostOf(rRoot);
          while (host) {
            if (host === node) return true;
            const hr = rootOf(host);
            host = hostOf(hr) || null;
          }
        }
      }
      return false;
    };

    const readTextNode = (tn, ownerEl) => {
      if (!isTextDrawn(tn, ownerEl)) return '';
      const val = valueOf(tn) || '';
      if (!ranges) return val;
      const root = rootOf(tn);
      let out = '';
      for (const r of ranges) {
        const rRoot = rootOf(r.commonAncestorContainer);
        if (rRoot !== root) continue;
        try {
          if (!r.intersectsNode(tn)) continue;
        } catch { continue; }
        const start = r.startContainer === tn ? r.startOffset : 0;
        const end = r.endContainer === tn ? r.endOffset : val.length;
        if (end > start) out += val.slice(start, end);
      }
      return out;
    };

    let truncated = false;
    let steps = 0;
    const timedOut = () => {
      if ((++steps & 63) === 0 && performance.now() >= DEADLINE) {
        truncated = true;
        return true;
      }
      return false;
    };

    // Single-pass O(N) root selection up to MAX_TOTAL characters.
    const pickRoot = () => {
      const candidates = doc.body.querySelectorAll('main, [role="main"], article');
      const candSet = new Set(candidates);
      const lengths = new Map();
      let bodyLen = 0;
      const seen = new WeakSet();
      const stack = [];
      const measureDeadline = Math.min(DEADLINE, performance.now() + 450);
      let mSteps = 0;

      const scan = (node, owner) => {
        if ((++mSteps & 63) === 0 && performance.now() >= measureDeadline) return;
        if (bodyLen >= MAX_TOTAL * 2 && stack.length === 0) return;
        if (!node) return;
        if (typeOf(node) === 3) {
          const val = (valueOf(node) || '').trim();
          if (!val) return;
          if (!isTextDrawn(node, owner)) return;
          const len = val.length;
          bodyLen = Math.min(MAX_TOTAL * 2, bodyLen + len);
          for (let i = 0; i < stack.length; i++) {
            const c = stack[i];
            const prev = lengths.get(c) || 0;
            if (prev < MAX_TOTAL) lengths.set(c, Math.min(MAX_TOTAL, prev + len));
          }
          return;
        }
        if (typeOf(node) !== 1 || seen.has(node)) return;
        seen.add(node);
        const tag = tagOf(node);
        if (SKIP_TAGS.has(tag) || FRAME_TAGS.has(tag) || isHidden(node) || isFormControl(node)) return;
        const isCand = candSet.has(node);
        if (isCand) stack.push(node);
        for (const ch of childList(node)) {
          scan(ch, node);
          if ((mSteps & 63) === 0 && performance.now() >= measureDeadline) break;
        }
        if (isCand) stack.pop();
      };

      scan(doc.body, doc.body);
      if (bodyLen === 0) return null;

      let bestMain = null;
      let bestArticle = null;
      for (const [el, len] of lengths) {
        if (len === 0) continue;
        if (len < 80 && len < bodyLen * 0.5) continue;
        if (tagOf(el) === 'article') {
          if (!bestArticle || len > bestArticle.len) bestArticle = { el, len };
        } else {
          if (!bestMain || len > bestMain.len) bestMain = { el, len };
        }
      }
      if (bestMain && bestArticle) {
        return bestArticle.len >= bestMain.len * 0.7 ? bestArticle.el : bestMain.el;
      }
      if (bestArticle) return bestArticle.el;
      if (bestMain) return bestMain.el;
      return doc.body;
    };

    const root = scope === 'selection' ? doc.body : pickRoot();
    if (!root) {
      return { status: 'unreadable' };
    }

    const blocks = [];
    let totalChars = 0;
    let frames = 0;
    let fields = 0;
    let inlineBuf = '';
    const visited = new WeakSet();

    const shouldStop = () => truncated || timedOut();

    const safeSlice = (str, limit) => {
      if (str.length <= limit) return [str, ''];
      let cut = limit;
      const code = str.charCodeAt(cut - 1);
      if (code >= 0xd800 && code <= 0xdbff && cut > 1) cut -= 1;
      return [str.slice(0, cut), str.slice(cut)];
    };

    const pushBlock = (kind, level, text) => {
      if (!text) return;
      let rest = text;
      while (rest.length > 0) {
        if (blocks.length >= MAX_BLOCKS || totalChars >= MAX_TOTAL) {
          truncated = true;
          return;
        }
        const limit = Math.min(MAX_BLOCK, MAX_TOTAL - totalChars);
        const [chunk, next] = safeSlice(rest, limit);
        const clean = kind === 'code' ? chunk.replace(/^\n+|\n+$/g, '') : chunk.trim();
        if (clean) {
          blocks.push({ kind, level: kind === 'heading' ? level : null, text: clean });
          totalChars += clean.length;
        }
        rest = next;
        if (rest.length > 0 && (blocks.length >= MAX_BLOCKS || totalChars >= MAX_TOTAL)) {
          truncated = true;
          return;
        }
      }
    };

    const flushInline = () => {
      const text = collapseWs(inlineBuf);
      inlineBuf = '';
      if (text) pushBlock('paragraph', null, text);
    };

    const collectChildrenPlain = (el, preserveWs) => {
      const sep = preserveWs ? '\n' : ' ';
      let out = '';
      const cap = MAX_TOTAL - totalChars + MAX_BLOCK;
      for (const ch of childList(el)) {
        if (shouldStop()) break;
        const blk = typeOf(ch) === 1 && isBlockElement(ch);
        if (blk && out && !out.endsWith(sep)) out += sep;
        const part = collectPlain(ch, preserveWs, el);
        if (part) {
          out += part;
          if (blk && !out.endsWith(sep)) out += sep;
        }
        if (out.length > cap) {
          truncated = true;
          break;
        }
      }
      return out;
    };

    const collectPlain = (node, preserveWs, owner) => {
      if (shouldStop() || !node) return '';
      if (typeOf(node) === 3) return readTextNode(node, owner);
      if (typeOf(node) !== 1 || visited.has(node)) return '';
      if (!intersectsSelection(node)) return '';
      visited.add(node);
      const tag = tagOf(node);
      if (SKIP_TAGS.has(tag)) return '';
      if (FRAME_TAGS.has(tag)) { frames++; return ''; }
      if (isHidden(node)) return '';
      if (isFormControl(node)) { fields++; return ''; }
      if (tag === 'br') return preserveWs ? '\n' : ' ';
      return collectChildrenPlain(node, preserveWs);
    };

    const collectQuoteChildren = (el, lines) => {
      let buf = '';
      for (const ch of childList(el)) {
        if (shouldStop()) break;
        if (typeOf(ch) === 1 && isBlockElement(ch)) {
          const t = collapseWs(buf);
          if (t) lines.push(t);
          buf = '';
          const inner = collectQuoteLines(ch, lines, el);
          const it = collapseWs(inner);
          if (it) lines.push(it);
        } else {
          buf += collectQuoteLines(ch, lines, el);
        }
      }
      return buf;
    };

    const collectQuoteLines = (node, lines, owner) => {
      if (shouldStop() || !node) return '';
      if (typeOf(node) === 3) return readTextNode(node, owner);
      if (typeOf(node) !== 1 || visited.has(node)) return '';
      if (!intersectsSelection(node)) return '';
      visited.add(node);
      const tag = tagOf(node);
      if (SKIP_TAGS.has(tag)) return '';
      if (FRAME_TAGS.has(tag)) { frames++; return ''; }
      if (isHidden(node)) return '';
      if (isFormControl(node)) { fields++; return ''; }
      if (tag === 'br') return ' ';
      const block = isBlockElement(node);
      const buf = collectQuoteChildren(node, lines);
      if (block) {
        const t = collapseWs(buf);
        if (t) lines.push(t);
        return '';
      }
      return buf;
    };

    const collectList = (listEl, lines, depth, state) => {
      if (shouldStop()) return;
      const prefix = '  '.repeat(Math.min(depth, 4)) + '- ';
      for (const ch of childList(listEl)) {
        if (shouldStop()) return;
        if (typeOf(ch) !== 1 || visited.has(ch)) continue;
        if (!intersectsSelection(ch)) continue;
        const tag = tagOf(ch);
        if (SKIP_TAGS.has(tag)) continue;
        if (FRAME_TAGS.has(tag)) { visited.add(ch); frames++; continue; }
        if (isHidden(ch)) { visited.add(ch); continue; }
        if (isFormControl(ch)) { visited.add(ch); fields++; continue; }
        if (tag === 'li') {
          visited.add(ch);
          let itemBuf = '';
          const nestedLists = [];
          const walkLi = (n, owner) => {
            if (shouldStop() || !n) return;
            if (typeOf(n) === 3) { itemBuf += readTextNode(n, owner); return; }
            if (typeOf(n) !== 1 || visited.has(n)) return;
            if (!intersectsSelection(n)) return;
            const t = tagOf(n);
            if (SKIP_TAGS.has(t)) { visited.add(n); return; }
            if (FRAME_TAGS.has(t)) { visited.add(n); frames++; return; }
            if (isHidden(n)) { visited.add(n); return; }
            if (isFormControl(n)) { visited.add(n); fields++; return; }
            if (t === 'ul' || t === 'ol') { nestedLists.push(n); return; }
            visited.add(n);
            if (t === 'br') { itemBuf += ' '; return; }
            const blk = isBlockElement(n);
            if (blk && itemBuf && !/\s$/.test(itemBuf)) itemBuf += ' ';
            for (const c of childList(n)) walkLi(c, n);
            if (blk && itemBuf && !/\s$/.test(itemBuf)) itemBuf += ' ';
          };
          for (const c of childList(ch)) walkLi(c, ch);
          const itemText = collapseWs(itemBuf);
          if (itemText) {
            const line = prefix + itemText;
            lines.push(line);
            state.chars += line.length + 1;
            if (totalChars + state.chars > MAX_TOTAL + MAX_BLOCK) {
              truncated = true;
              return;
            }
          }
          for (const nl of nestedLists) {
            if (shouldStop()) return;
            visited.add(nl);
            collectList(nl, lines, depth + 1, state);
          }
        } else if (tag === 'ul' || tag === 'ol') {
          visited.add(ch);
          collectList(ch, lines, depth + 1, state);
        }
      }
    };

    const collectTable = tableEl => {
      const captions = [];
      const rows = [];
      let chars = 0;
      const walkTable = el => {
        if (shouldStop()) return;
        for (const ch of childList(el)) {
          if (shouldStop()) return;
          if (typeOf(ch) !== 1 || visited.has(ch)) continue;
          if (!intersectsSelection(ch)) continue;
          const tag = tagOf(ch);
          if (SKIP_TAGS.has(tag)) { visited.add(ch); continue; }
          if (FRAME_TAGS.has(tag)) { visited.add(ch); frames++; continue; }
          if (isHidden(ch)) { visited.add(ch); continue; }
          if (isFormControl(ch)) { visited.add(ch); fields++; continue; }
          if (tag === 'caption') {
            visited.add(ch);
            const cap = collapseWs(collectChildrenPlain(ch, false));
            if (cap) captions.push(cap);
          } else if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
            visited.add(ch);
            walkTable(ch);
          } else if (tag === 'tr') {
            visited.add(ch);
            const cells = [];
            for (const cell of childList(ch)) {
              if (shouldStop()) return;
              if (typeOf(cell) !== 1 || visited.has(cell)) continue;
              if (!intersectsSelection(cell)) continue;
              const ct = tagOf(cell);
              if (ct === 'td' || ct === 'th') {
                const txt = collapseWs(collectPlain(cell, false, cell));
                cells.push(txt);
              }
            }
            if (cells.some(c => c.length > 0)) {
              const row = cells.join(' | ');
              rows.push(row);
              chars += row.length + 1;
              if (totalChars + chars > MAX_TOTAL + MAX_BLOCK) {
                truncated = true;
                return;
              }
            }
          }
        }
      };
      walkTable(tableEl);
      return { captions, table: rows.join('\n') };
    };

    const walk = (node, owner) => {
      if (shouldStop() || !node) return;
      if (typeOf(node) === 3) {
        inlineBuf += readTextNode(node, owner);
        return;
      }
      if (typeOf(node) !== 1 || visited.has(node)) return;
      if (!intersectsSelection(node)) return;
      visited.add(node);

      const tag = tagOf(node);
      if (SKIP_TAGS.has(tag)) return;
      if (FRAME_TAGS.has(tag)) { frames++; return; }
      if (isHidden(node)) return;
      if (isFormControl(node)) { fields++; return; }
      if (tag === 'br') { inlineBuf += ' '; return; }

      if (HEADING_TAGS.has(tag)) {
        flushInline();
        const text = collapseWs(collectChildrenPlain(node, false));
        if (text) pushBlock('heading', Number(tag[1]), text);
        return;
      }
      if (tag === 'pre') {
        flushInline();
        const raw = collectChildrenPlain(node, true)
          .replace(/\r\n?/g, '\n')
          .replace(/^\n+|\n+$/g, '');
        if (raw.trim()) pushBlock('code', null, raw);
        return;
      }
      if (tag === 'blockquote') {
        flushInline();
        const lines = [];
        const tail = collapseWs(collectQuoteChildren(node, lines));
        if (tail) lines.push(tail);
        if (lines.length > 0) pushBlock('quote', null, lines.join('\n'));
        return;
      }
      if (tag === 'ul' || tag === 'ol') {
        flushInline();
        const lines = [];
        collectList(node, lines, 0, { chars: 0 });
        if (lines.length > 0) pushBlock('list', null, lines.join('\n'));
        return;
      }
      if (tag === 'table') {
        // Layout tables containing nested tables are walked as ordinary content.
        if (node.querySelector('table')) {
          flushInline();
          for (const ch of childList(node)) {
            walk(ch, node);
            if (shouldStop()) break;
          }
          flushInline();
          return;
        }
        flushInline();
        const { captions, table } = collectTable(node);
        for (const cap of captions) pushBlock('paragraph', null, cap);
        if (table) pushBlock('table', null, table);
        return;
      }

      const block = isBlockElement(node);
      if (block) flushInline();
      for (const ch of childList(node)) {
        walk(ch, node);
        if (shouldStop()) break;
      }
      if (block) flushInline();
    };

    visited.add(root);
    for (const ch of childList(root)) {
      walk(ch, root);
      if (shouldStop()) break;
    }
    flushInline();

    if (blocks.length === 0) {
      if (scope === 'selection') {
        return { status: hadNonFormSelection ? 'unreadable' : 'empty' };
      }
      return { status: 'unreadable' };
    }
    return { status: 'ok', blocks, truncated, frames, fields };
  } catch {
    return { status: 'unreadable' };
  }
}"#;

const CLEAR_HIGHLIGHT_FN: &str = r#"(() => {
  try {
    if (typeof CSS !== 'undefined' && CSS.highlights) {
      try { CSS.highlights.delete('nagi-passage'); } catch {}
    }
    const isOurs = sheet => {
      try {
        return sheet.cssRules.length === 1
          && sheet.cssRules[0].cssText.includes('nagi-passage');
      } catch {
        return false;
      }
    };
    const stripRoot = root => {
      try {
        if (!root || !('adoptedStyleSheets' in root)) return;
        const cur = [...root.adoptedStyleSheets];
        const kept = cur.filter(s => !isOurs(s));
        if (kept.length !== cur.length) root.adoptedStyleSheets = kept;
      } catch {}
    };
    stripRoot(document);
    if (doc.body) {
      const seen = new WeakSet();
      const walk = el => {
        if (!el || typeOf(el) !== 1 || seen.has(el)) return;
        seen.add(el);
        if (shadowOf(el)) {
          stripRoot(shadowOf(el));
          for (const ch of nodesOf(shadowOf(el))) walk(ch);
        }
        for (const ch of elementsOf(el)) walk(ch);
      };
      walk(doc.body);
    }
  } catch {}
  return true;
})()"#;

const REVEAL_FN: &str = r#"function(rawPieces) {
  try {
    const isOurs = sheet => {
      try {
        return sheet.cssRules.length === 1
          && sheet.cssRules[0].cssText.includes('nagi-passage');
      } catch {
        return false;
      }
    };
    const stripRoot = root => {
      try {
        if (!root || !('adoptedStyleSheets' in root)) return;
        const cur = [...root.adoptedStyleSheets];
        const kept = cur.filter(s => !isOurs(s));
        if (kept.length !== cur.length) root.adoptedStyleSheets = kept;
      } catch {}
    };
    const ensureSheet = root => {
      try {
        if (!root || !('adoptedStyleSheets' in root) || typeof CSSStyleSheet !== 'function') return;
        for (const s of root.adoptedStyleSheets) {
          if (isOurs(s)) return;
        }
        const sheet = new CSSStyleSheet();
        sheet.replaceSync('::highlight(nagi-passage) { background-color: #ffe08a; color: #1f1f1e; }');
        root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
      } catch {}
    };

    if (typeof CSS !== 'undefined' && CSS.highlights) {
      try { CSS.highlights.delete('nagi-passage'); } catch {}
    }
    stripRoot(document);

    if (!Array.isArray(rawPieces) || !doc.body) return { status: 'changed' };
    const pieces = rawPieces
      .filter(p => typeof p === 'string')
      .map(p => p.replace(/\s+/g, ' ').trim())
      .filter(p => p.length > 0);
    if (pieces.length === 0) return { status: 'changed' };

    const DEADLINE = performance.now() + 1500;
    const MAX_CHARS = 250000;
    const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'iframe', 'frame', 'object', 'embed', 'video', 'audio', 'canvas', 'applet', 'map']);
    const FORM_TAGS = new Set(['input', 'textarea', 'select', 'option', 'button']);
    const BLOCK_TAGS = new Set([
      'p', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside',
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'ul', 'ol', 'pre', 'blockquote',
      'table', 'tr', 'td', 'th', 'dt', 'dd', 'figcaption', 'summary', 'details', 'br', 'caption',
    ]);

    const chars = [];
    const nodes = [];
    const offsets = [];
    const seen = new WeakSet();
    const shadowRoots = new Set();
    let lastWasSpace = true;
    let steps = 0;
    let stopped = false;

    const pushSpace = (node, offset) => {
      if (!lastWasSpace && chars.length < MAX_CHARS) {
        chars.push(' ');
        nodes.push(node);
        offsets.push(offset);
        lastWasSpace = true;
      }
    };

    const walk = (node, owner) => {
      if (stopped || !node || chars.length >= MAX_CHARS) { stopped = true; return; }
      if ((++steps & 127) === 0 && performance.now() >= DEADLINE) { stopped = true; return; }
      if (typeOf(node) === 3) {
        if (owner && parseFloat(getComputedStyle(owner).fontSize) < 1) return;
        const s = valueOf(node) || '';
        for (let i = 0; i < s.length; i++) {
          if (chars.length >= MAX_CHARS) { stopped = true; return; }
          const ch = s[i];
          if (/\s/.test(ch)) {
            pushSpace(node, i);
          } else {
            chars.push(ch);
            nodes.push(node);
            offsets.push(i);
            lastWasSpace = false;
          }
        }
        return;
      }
      if (typeOf(node) !== 1 || seen.has(node)) return;
      seen.add(node);
      if (shadowOf(node)) {
        shadowRoots.add(shadowOf(node));
        stripRoot(shadowOf(node));
      }
      const tag = tagOf(node);
      if (SKIP_TAGS.has(tag) || FORM_TAGS.has(tag) || isEditable(node)) return;
      if (isHidden(node)) return;
      if (tag === 'br') { pushSpace(null, 0); return; }
      const isBlock = BLOCK_TAGS.has(tag);
      if (isBlock) pushSpace(null, 0);
      for (const ch of childList(node)) {
        walk(ch, node);
        if (stopped) return;
      }
      if (isBlock) pushSpace(null, 0);
    };

    walk(doc.body, doc.body);
    const norm = chars.join('');

    const findMatch = (haystack, seq, maxGap) => {
      let from = 0;
      while (from < haystack.length) {
        const first = haystack.indexOf(seq[0], from);
        if (first === -1) return null;
        let cur = first + seq[0].length;
        let ok = true;
        for (let i = 1; i < seq.length; i++) {
          const next = haystack.indexOf(seq[i], cur);
          if (next === -1 || next - cur > maxGap) {
            ok = false;
            break;
          }
          cur = next + seq[i].length;
        }
        if (ok) return [first, cur];
        from = first + 1;
      }
      return null;
    };

    let span = findMatch(norm, pieces, 64) || findMatch(norm, pieces, 512);
    if (!span) {
      const lowerNorm = norm.toLowerCase();
      if (lowerNorm.length === norm.length) {
        const lowerPieces = pieces.map(p => p.toLowerCase());
        span = findMatch(lowerNorm, lowerPieces, 64) || findMatch(lowerNorm, lowerPieces, 512);
      }
    }
    if (!span) return { status: 'changed' };

    const [matchStart, matchEnd] = span;
    const ranges = [];
    const touchedRoots = new Set();
    let segStart = -1;
    let segEnd = -1;
    let segRoot = null;

    const flushSeg = () => {
      if (segStart === -1 || segEnd < segStart) return;
      const r = newRange();
      r.setStart(nodes[segStart], offsets[segStart]);
      r.setEnd(nodes[segEnd], Math.min(offsets[segEnd] + 1, (nodes[segEnd].nodeValue || '').length));
      ranges.push(r);
      touchedRoots.add(segRoot);
      segStart = -1;
      segEnd = -1;
      segRoot = null;
    };

    for (let i = matchStart; i < matchEnd; i++) {
      const n = nodes[i];
      if (!n) continue;
      const root = rootOf(n);
      if (segRoot && root !== segRoot) flushSeg();
      if (segStart === -1) {
        segStart = i;
        segRoot = root;
      }
      segEnd = i;
    }
    flushSeg();

    if (ranges.length === 0) return { status: 'changed' };

    const firstRange = ranges[0];
    const reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const behavior = reduced ? 'auto' : 'smooth';

    let adjustedShiftY = 0;
    let anc = typeOf(firstRange.startContainer) === 1
      ? firstRange.startContainer
      : parentOf(firstRange.startContainer);
    while (anc && anc !== doc.body && anc !== doc.root) {
      const cs = getComputedStyle(anc);
      const oy = cs.overflowY;
      if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && fullHeight(anc) > viewHeight(anc) + 1) {
        const rr = firstRange.getBoundingClientRect();
        const er = boxOf(anc);
        const oldTop = scrolledY(anc);
        const target = Math.max(
          0,
          Math.min(fullHeight(anc) - viewHeight(anc), oldTop + (rr.top - adjustedShiftY - er.top) - er.height / 3)
        );
        const delta = target - oldTop;
        if (Math.abs(delta) > 1) {
          scrollBox(anc, { top: target, behavior });
          const moved = scrolledY(anc) - oldTop;
          adjustedShiftY += (delta - moved);
        }
      }
      const ox = cs.overflowX;
      if ((ox === 'auto' || ox === 'scroll' || ox === 'overlay') && fullWidth(anc) > viewWidth(anc) + 1) {
        const rr = firstRange.getBoundingClientRect();
        const er = boxOf(anc);
        if (rr.left < er.left || rr.right > er.right) {
          const targetX = Math.max(0, scrolledX(anc) + (rr.left - er.left) - er.width / 3);
          scrollBox(anc, { left: targetX, behavior });
        }
      }
      anc = up(anc);
    }

    const rect = firstRange.getBoundingClientRect();
    const targetTop = Math.max(0, window.scrollY + (rect.top - adjustedShiftY) - window.innerHeight / 3);
    try {
      window.scrollTo({ top: targetTop, behavior });
    } catch {
      window.scrollTo(0, targetTop);
    }

    if (typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight === 'function') {
      ensureSheet(document);
      for (const r of touchedRoots) {
        if (r && r !== document) ensureSheet(r);
      }
      try {
        CSS.highlights.set('nagi-passage', new Highlight(...ranges));
      } catch {}
    }

    return { status: 'shown' };
  } catch {
    return { status: 'changed' };
  }
}"#;

/// Keeps a page that is not on screen awake while it is read. It has no window
/// to draw in, and goes back to rest afterwards unless it was opened meanwhile.
struct Peek<'a>(&'a AppHandle, Webview, String);
impl<'a> Peek<'a> {
    fn begin(app: &'a AppHandle, w: &Webview, id: &str) -> Result<Self> {
        native::action(w, native::Action::Peek)?;
        Ok(Self(app, w.clone(), id.to_owned()))
    }
}
impl Drop for Peek<'_> {
    fn drop(&mut self) {
        let b = self.0.state::<Browser>();
        let _gate = b.gate();
        let hidden = b.pages().get(&self.2).is_some_and(|p| p.hidden.is_some());
        if hidden {
            let _ = native::action(&self.1, native::Action::EndPeek);
        }
    }
}

#[tauri::command(async)]
pub fn browser_read(
    app: AppHandle,
    workspace_id: String,
    id: String,
    scope: ReadScope,
) -> Result<Option<PageCapture>> {
    let (before, w, _peek) = {
        let b = app.state::<Browser>();
        let gate = b.gate();
        if b.is_closing(&id) || gate.as_deref() != Some(workspace_id.as_str()) {
            return Err(missing());
        }
        let mut pages = b.pages();
        if let Some(page) = pages.get_mut(&id) {
            if page.workspace_id != workspace_id {
                return Err(missing());
            }
            if page.error.is_some() {
                return Err(AppError::Unreadable);
            }
            let w = view(&app, &id).map_err(|_| not_live())?;
            let hidden = page.hidden.is_some();
            if hidden {
                page.wake(false);
            }
            let instance = page.instance;
            let navigation = page.navigation;
            let fallback_url = page.url.clone();
            let ws = page.workspace_id.clone();
            drop(pages);
            let peek = match hidden {
                true => Some(Peek::begin(&app, &w, &id)?),
                false => None,
            };
            drop(gate);
            let live_url = w.url().map(|u| u.to_string()).unwrap_or(fallback_url);
            (
                ReadBinding {
                    instance,
                    navigation,
                    url: live_url,
                    workspace_id: ws,
                },
                w,
                peek,
            )
        } else {
            drop(pages);
            drop(gate);
            let t = tab(&app.state::<Store>(), &id)?;
            if t.workspace_id != workspace_id {
                return Err(missing());
            }
            return Err(not_live());
        }
    };

    let scope_json = serde_json::to_string(&scope)?;
    let js = with_dom(&format!("({READ_FN})({scope_json})"));
    let reply = native::eval_isolated(&w, &js, READ_TIMEOUT, READ_EVAL_TIMEOUT_MS, READ_MAX_BYTES);

    let after_live_url = w.url().ok().map(|u| u.to_string());
    let (after, active_ws, title, has_error) = {
        let b = app.state::<Browser>();
        let gate = b.gate();
        let active_ws = gate.clone();
        let pages = b.pages();
        match pages.get(&id).filter(|p| p.live) {
            Some(page) => match after_live_url {
                Some(url) => (
                    Some(ReadBinding {
                        instance: page.instance,
                        navigation: page.navigation,
                        url,
                        workspace_id: page.workspace_id.clone(),
                    }),
                    active_ws,
                    page.title.clone(),
                    page.error.is_some(),
                ),
                None => (None, active_ws, String::new(), false),
            },
            None => (None, active_ws, String::new(), false),
        }
    };
    verify_binding(&before, after.as_ref(), active_ws.as_deref())?;
    if has_error {
        return Err(AppError::Unreadable);
    }

    let raw = reply?;
    let clean_url =
        crate::notes::clean_source_url(&before.url).map_err(|_| AppError::Unreadable)?;
    let source = NoteSource {
        url: clean_url,
        title: title.chars().take(MAX_TITLE_CHARS).collect(),
        captured_at: now_ms(),
    };
    validate_capture(raw, &id, scope, source)
}

#[tauri::command(async)]
pub fn browser_reveal(
    app: AppHandle,
    workspace_id: String,
    tab_id: Option<String>,
    url: String,
    text: String,
) -> Result<RevealResult> {
    let not_open = || {
        Ok(RevealResult {
            status: RevealStatus::NotOpen,
            tab_id: None,
        })
    };
    if crate::notes::clean_source_url(&url).is_err() {
        return not_open();
    }

    let mut snapshot: Vec<(String, String, bool, String, bool)> = {
        let b = app.state::<Browser>();
        let gate = b.gate();
        if gate.as_deref() != Some(workspace_id.as_str()) {
            return not_open();
        }
        let pages = b.pages();
        pages
            .values()
            .filter(|p| p.workspace_id == workspace_id && p.live && p.error.is_none())
            .map(|p| {
                (
                    p.id.clone(),
                    p.workspace_id.clone(),
                    p.live,
                    p.url.clone(),
                    p.hidden.is_none(),
                )
            })
            .collect()
    };
    snapshot.sort_by(|a, b| b.4.cmp(&a.4).then_with(|| a.0.cmp(&b.0)));

    let mut live_tabs: Vec<(String, String, bool, String, bool, Webview)> = Vec::new();
    for (id, ws, live, fallback_url, visible) in snapshot {
        let Ok(w) = view(&app, &id) else { continue };
        let current_url = w.url().map(|u| u.to_string()).unwrap_or(fallback_url);
        live_tabs.push((id, ws, live, current_url, visible, w));
    }

    let candidates: Vec<TabCandidate<'_>> = live_tabs
        .iter()
        .map(|(id, ws, live, cur_url, _, _)| TabCandidate {
            id: id.as_str(),
            workspace_id: ws.as_str(),
            live: *live,
            url: cur_url.as_str(),
        })
        .collect();

    let Some(matched_id) = pick_reveal_tab(&candidates, &workspace_id, tab_id.as_deref(), &url)
    else {
        return not_open();
    };
    let matched_id = matched_id.to_owned();
    let Some((_, _, _, _, visible, w)) = live_tabs.into_iter().find(|t| t.0 == matched_id) else {
        return not_open();
    };
    // WebView2 defers DevTools protocol callbacks while SetIsVisible(false).
    if !visible {
        return Ok(RevealResult {
            status: RevealStatus::Hidden,
            tab_id: Some(matched_id),
        });
    }

    // Advance reveal_gen so any earlier 12 s cleanup timer becomes a no-op.
    let token = {
        let b = app.state::<Browser>();
        let mut pages = b.pages();
        pages.get_mut(&matched_id).map(|p| {
            p.reveal_gen = p.reveal_gen.wrapping_add(1);
            (p.instance, p.navigation, p.reveal_gen)
        })
    };

    let pieces = reveal_pieces(&text);
    if pieces.is_empty() {
        let _ = native::eval_isolated(
            &w,
            &with_dom(CLEAR_HIGHLIGHT_FN),
            REVEAL_TIMEOUT,
            REVEAL_EVAL_TIMEOUT_MS,
            REVEAL_MAX_BYTES,
        );
        return Ok(RevealResult {
            status: RevealStatus::Changed,
            tab_id: Some(matched_id),
        });
    }

    let payload = serde_json::to_string(&pieces)?
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    let js = with_dom(&format!("({REVEAL_FN})({payload})"));
    let status = match native::eval_isolated(
        &w,
        &js,
        REVEAL_TIMEOUT,
        REVEAL_EVAL_TIMEOUT_MS,
        REVEAL_MAX_BYTES,
    ) {
        Ok(v) if v.get("status").and_then(Value::as_str) == Some("shown") => RevealStatus::Shown,
        _ => RevealStatus::Changed,
    };

    if status == RevealStatus::Shown {
        if let Some((instance, navigation, reveal_gen)) = token {
            let clear_app = app.clone();
            let clear_id = matched_id.clone();
            std::thread::spawn(move || {
                std::thread::sleep(REVEAL_TTL);
                let still_active = clear_app
                    .state::<Browser>()
                    .pages()
                    .get(&clear_id)
                    .is_some_and(|p| {
                        p.live
                            && p.instance == instance
                            && p.navigation == navigation
                            && p.reveal_gen == reveal_gen
                    });
                if !still_active {
                    return;
                }
                if let Ok(wv) = view(&clear_app, &clear_id) {
                    let _ = native::eval_isolated(
                        &wv,
                        &with_dom(CLEAR_HIGHLIGHT_FN),
                        REVEAL_TIMEOUT,
                        REVEAL_EVAL_TIMEOUT_MS,
                        REVEAL_MAX_BYTES,
                    );
                }
            });
        }
    }

    Ok(RevealResult {
        status,
        tab_id: Some(matched_id),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn sample_source() -> NoteSource {
        NoteSource {
            url: "https://example.invalid/doc".into(),
            title: "Doc".into(),
            captured_at: 1_700_000_000_000,
        }
    }

    #[test]
    fn rejects_hostile_wrong_types() {
        for bad in [
            json!(null),
            json!("string"),
            json!(42),
            json!({}),
            json!({"status": 123}),
            json!({"status": "bogus", "blocks": []}),
            json!({"status": "ok", "blocks": "not-an-array"}),
            json!({"status": "ok", "blocks": [], "truncated": "yes"}),
            json!({"status": "ok", "blocks": [], "frames": -1}),
            json!({"status": "ok", "blocks": [], "fields": "two"}),
            json!({"status": "ok", "blocks": [42]}),
            json!({"status": "ok", "blocks": [{"kind": "script", "text": "x"}]}),
            json!({"status": "ok", "blocks": [{"kind": "paragraph", "text": 99}]}),
            json!({"status": "ok", "blocks": [{"kind": "heading", "level": 0, "text": "H"}]}),
            json!({"status": "ok", "blocks": [{"kind": "heading", "level": 7, "text": "H"}]}),
            json!({"status": "ok", "blocks": [{"kind": "heading", "level": "2", "text": "H"}]}),
            json!({"status": "ok", "blocks": [{"kind": "heading", "text": "H"}]}),
        ] {
            let res = validate_capture(bad.clone(), "t1", ReadScope::Page, sample_source());
            assert!(res.is_err(), "should reject hostile reply: {bad}");
        }
    }

    #[test]
    fn a_kept_passage_is_the_blocks_as_text_up_to_a_limit() {
        let reply = json!({"status": "ok", "blocks": [
            {"kind": "heading", "level": 2, "text": "The sill"},
            {"kind": "paragraph", "text": "Wait for hé\u{200B}ight."}
        ]});
        let kept = validate_capture(reply, "t1", ReadScope::Selection, sample_source())
            .unwrap()
            .unwrap();
        let whole = "The sill\n\nWait for héight.";
        assert_eq!(kept.as_text(100), (whole.into(), false));
        assert_eq!(kept.as_text(whole.chars().count()), (whole.into(), false));
        assert_eq!(kept.as_text(21), ("The sill\n\nWait for hé".into(), true));
    }

    #[test]
    fn drops_tag_characters_bidi_overrides_and_invisible_formatters() {
        let sneaky = format!(
            "Safe{}\u{202E}hidden\u{202C} \u{2066}iso\u{2069}\u{200B}\u{FEFF}\u{00AD}text",
            "\u{E0001}\u{E0049}\u{E0047}\u{E004E}\u{E004F}\u{E0052}\u{E0045}\u{E007F}"
        );
        let reply = json!({
            "status": "ok",
            "blocks": [
                {"kind": "paragraph", "text": sneaky},
                {"kind": "code", "text": "a\u{202E}b\u{E0041}\nc"}
            ]
        });
        let cap = validate_capture(reply, "t1", ReadScope::Page, sample_source())
            .unwrap()
            .unwrap();
        assert_eq!(cap.blocks[0].text, "Safehidden isotext");
        assert_eq!(cap.blocks[1].text, "ab\nc");
        assert!(cap
            .blocks
            .iter()
            .flat_map(|b| b.text.chars())
            .all(|c| !('\u{E0000}'..='\u{E007F}').contains(&c)
                && !('\u{202A}'..='\u{202E}').contains(&c)
                && !('\u{2060}'..='\u{206F}').contains(&c)));
    }

    #[test]
    fn ignores_page_supplied_duplicate_ids_and_non_heading_levels() {
        let reply = json!({
            "status": "ok",
            "blocks": [
                {"id": "p1", "kind": "heading", "level": 2, "text": "  Title\t\nHere  "},
                {"id": "p1", "kind": "paragraph", "level": 5, "text": "First   paragraph"},
                {"id": "<script>", "kind": "code", "level": 1, "text": "\n  let x = 1;\n  let y = 2;\n"}
            ],
            "truncated": false,
            "frames": 2,
            "fields": 3
        });
        let cap = validate_capture(reply, "t1", ReadScope::Page, sample_source())
            .unwrap()
            .unwrap();
        assert_eq!(cap.blocks.len(), 3);
        let ids: Vec<_> = cap.blocks.iter().map(|b| b.id.as_str()).collect();
        assert_eq!(ids, ["p1", "p2", "p3"]);
        assert_eq!(ids.iter().collect::<HashSet<_>>().len(), 3);
        assert_eq!(cap.blocks[0].level, Some(2));
        assert_eq!(cap.blocks[0].text, "Title Here");
        assert_eq!(cap.blocks[1].level, None);
        assert_eq!(cap.blocks[1].text, "First paragraph");
        assert_eq!(cap.blocks[2].level, None);
        assert_eq!(cap.blocks[2].text, "  let x = 1;\n  let y = 2;");
        assert_eq!(cap.omitted.frames, 2);
        assert_eq!(cap.omitted.fields, 3);
        assert!(!cap.omitted.truncated);
        assert_eq!(
            cap.characters,
            cap.blocks
                .iter()
                .map(|b| b.text.chars().count())
                .sum::<usize>()
        );
    }

    #[test]
    fn enforces_block_count_cap_and_sets_truncated() {
        let raw_blocks: Vec<Value> = (0..MAX_BLOCKS + 50)
            .map(|i| json!({"kind": "paragraph", "text": format!("Block {i}")}))
            .collect();
        let cap = validate_capture(
            json!({"status": "ok", "blocks": raw_blocks}),
            "t1",
            ReadScope::Page,
            sample_source(),
        )
        .unwrap()
        .unwrap();
        assert_eq!(cap.blocks.len(), MAX_BLOCKS);
        assert!(cap.omitted.truncated);
        assert_eq!(cap.blocks.last().unwrap().id, format!("p{MAX_BLOCKS}"));

        let exact: Vec<Value> = (0..MAX_BLOCKS)
            .map(|i| json!({"kind": "paragraph", "text": format!("Block {i}")}))
            .collect();
        let cap_exact = validate_capture(
            json!({"status": "ok", "blocks": exact}),
            "t1",
            ReadScope::Page,
            sample_source(),
        )
        .unwrap()
        .unwrap();
        assert_eq!(cap_exact.blocks.len(), MAX_BLOCKS);
        assert!(!cap_exact.omitted.truncated);
    }

    #[test]
    fn splits_huge_blocks_and_caps_total_characters() {
        let huge = "あ".repeat(MAX_TOTAL_CHARS + 5_000);
        let cap = validate_capture(
            json!({"status": "ok", "blocks": [{"kind": "paragraph", "text": huge}]}),
            "t1",
            ReadScope::Page,
            sample_source(),
        )
        .unwrap()
        .unwrap();
        assert!(cap.omitted.truncated);
        assert_eq!(cap.characters, MAX_TOTAL_CHARS);
        assert!(cap.blocks.len() <= MAX_BLOCKS);
        assert!(cap
            .blocks
            .iter()
            .all(|b| b.text.chars().count() <= MAX_BLOCK_CHARS));
        assert_eq!(cap.blocks.len(), MAX_TOTAL_CHARS / MAX_BLOCK_CHARS);

        let medium = "x".repeat(18_000);
        let cap2 = validate_capture(
            json!({"status": "ok", "blocks": [{"kind": "paragraph", "text": medium}]}),
            "t1",
            ReadScope::Page,
            sample_source(),
        )
        .unwrap()
        .unwrap();
        assert!(!cap2.omitted.truncated);
        assert_eq!(cap2.blocks.len(), 3);
        assert_eq!(cap2.characters, 18_000);
        assert!(cap2
            .blocks
            .iter()
            .all(|b| b.text.chars().count() <= MAX_BLOCK_CHARS));
    }

    #[test]
    fn unreadable_and_empty_selection_behave_as_contracted() {
        let err = validate_capture(
            json!({"status": "unreadable"}),
            "t1",
            ReadScope::Page,
            sample_source(),
        )
        .unwrap_err();
        assert_eq!(err.code(), "unreadable");

        let err_empty_page = validate_capture(
            json!({"status": "ok", "blocks": [{"kind": "paragraph", "text": "   "}]}),
            "t1",
            ReadScope::Page,
            sample_source(),
        )
        .unwrap_err();
        assert_eq!(err_empty_page.code(), "unreadable");

        let empty_sel = validate_capture(
            json!({"status": "empty"}),
            "t1",
            ReadScope::Selection,
            sample_source(),
        )
        .unwrap();
        assert!(empty_sel.is_none());
    }

    #[test]
    fn verify_binding_detects_navigation_pushstate_close_and_workspace_switch() {
        let base = ReadBinding {
            instance: 3,
            navigation: 7,
            url: "https://example.invalid/a".into(),
            workspace_id: "w1".into(),
        };
        assert!(verify_binding(&base, Some(&base), Some("w1")).is_ok());

        assert_eq!(
            verify_binding(&base, None, Some("w1")).unwrap_err().code(),
            "page_changed"
        );
        let mut nav_changed = base.clone();
        nav_changed.navigation = 8;
        assert_eq!(
            verify_binding(&base, Some(&nav_changed), Some("w1"))
                .unwrap_err()
                .code(),
            "page_changed"
        );
        let mut url_changed = base.clone();
        url_changed.url = "https://example.invalid/b".into();
        assert_eq!(
            verify_binding(&base, Some(&url_changed), Some("w1"))
                .unwrap_err()
                .code(),
            "page_changed"
        );
        let mut inst_changed = base.clone();
        inst_changed.instance = 4;
        assert_eq!(
            verify_binding(&base, Some(&inst_changed), Some("w1"))
                .unwrap_err()
                .code(),
            "page_changed"
        );
        assert_eq!(
            verify_binding(&base, Some(&base), Some("w2"))
                .unwrap_err()
                .code(),
            "page_changed"
        );
        assert_eq!(
            verify_binding(&base, Some(&base), None).unwrap_err().code(),
            "page_changed"
        );
    }

    #[test]
    fn pick_reveal_tab_matches_cleaned_url_workspace_liveness_and_preference() {
        let candidates = [
            TabCandidate {
                id: "t-other-ws",
                workspace_id: "w2",
                live: true,
                url: "https://example.invalid/doc?page=2",
            },
            TabCandidate {
                id: "t-dead",
                workspace_id: "w1",
                live: false,
                url: "https://example.invalid/doc?page=2",
            },
            TabCandidate {
                id: "t-first",
                workspace_id: "w1",
                live: true,
                url: "https://user:pw@example.invalid/doc?page=2&token=secret#frag",
            },
            TabCandidate {
                id: "t-pref",
                workspace_id: "w1",
                live: true,
                url: "https://example.invalid/doc?page=2&utm_source=feed",
            },
        ];

        assert_eq!(
            pick_reveal_tab(
                &candidates,
                "w1",
                Some("t-pref"),
                "https://example.invalid/doc?page=2"
            ),
            Some("t-pref")
        );
        assert_eq!(
            pick_reveal_tab(
                &candidates,
                "w1",
                Some("t-dead"),
                "https://example.invalid/doc?page=2"
            ),
            Some("t-first")
        );
        assert_eq!(
            pick_reveal_tab(
                &candidates,
                "w1",
                None,
                "https://example.invalid/doc?page=2&fbclid=xyz#other"
            ),
            Some("t-first")
        );
        assert_eq!(
            pick_reveal_tab(&candidates, "w1", None, "https://example.invalid/different"),
            None
        );
        assert_eq!(
            pick_reveal_tab(&candidates, "w1", None, "javascript:alert(1)"),
            None
        );
    }

    #[test]
    fn reveal_pieces_strips_list_and_table_markers_and_caps_at_300_chars() {
        assert_eq!(
            reveal_pieces("- First item\n  - Second item"),
            vec!["First item", "Second item"]
        );
        assert_eq!(
            reveal_pieces("Port | Tide\nNorth | High"),
            vec!["Port", "Tide", "North", "High"]
        );
        let long = "word ".repeat(100);
        let pieces = reveal_pieces(&long);
        let total: usize = pieces.iter().map(|p| p.chars().count()).sum();
        assert_eq!(total, MAX_REVEAL_NEEDLE_CHARS);
    }

    #[test]
    fn validate_capture_strips_invisible_and_bidi_chars_from_title() {
        let raw = serde_json::json!({
            "status": "ok",
            "blocks": [{ "kind": "paragraph", "text": "Plain harbour notes." }],
            "truncated": false,
            "frames": 0,
            "fields": 0
        });
        let source = NoteSource {
            url: "https://example.invalid/tides".into(),
            title: "Harbour\u{202E}evil\u{200B}\n\tNotes".into(),
            captured_at: 1,
        };
        let capture = validate_capture(raw, "tab-1", ReadScope::Page, source)
            .unwrap()
            .unwrap();
        assert_eq!(capture.source.title, "Harbourevil Notes");
    }
}
