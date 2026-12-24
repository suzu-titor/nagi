//! On-demand page capture (`browser_read`) and passage reveal (`browser_reveal`).
//! Everything returned by a page is treated as hostile and re-validated in Rust.
use super::*;
use crate::{notes::NoteSource, store::new_id};

pub(super) const MAX_BLOCKS: usize = 1_200;
pub(super) const MAX_TOTAL_CHARS: usize = 120_000;
pub(super) const MAX_BLOCK_CHARS: usize = 8_000;
pub(super) const MAX_TITLE_CHARS: usize = 512;
const MAX_REVEAL_NEEDLE_CHARS: usize = 300;
const READ_MAX_BYTES: usize = 2 * 1024 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(4);
const REVEAL_MAX_BYTES: usize = 4_096;
const REVEAL_TIMEOUT: Duration = Duration::from_secs(3);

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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RevealStatus {
    Shown,
    Changed,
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

pub(super) fn reveal_needle(text: &str) -> String {
    let collapsed: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().take(MAX_REVEAL_NEEDLE_CHARS).collect()
}

fn strip_controls(s: &str, keep_newlines: bool) -> String {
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
        } else if c.is_control() {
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
            let cleaned = strip_controls(raw, true);
            let trimmed = cleaned.trim_matches('\n');
            if trimmed.trim().is_empty() {
                String::new()
            } else {
                trimmed.to_owned()
            }
        }
        BlockKind::Heading | BlockKind::Paragraph => collapse_ws(&strip_controls(raw, false)),
        BlockKind::List | BlockKind::Quote | BlockKind::Table => strip_controls(raw, true)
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
    let mut count = 0;
    let mut byte_end = s.len();
    for (idx, _) in s.char_indices() {
        if count == max_chars {
            byte_end = idx;
            break;
        }
        count += 1;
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
    source: NoteSource,
) -> Result<Option<PageCapture>> {
    let obj = raw.as_object().ok_or_else(bad_reply)?;
    let status = obj.get("status").and_then(Value::as_str).ok_or_else(bad_reply)?;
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

const READ_FN: &str = r#"function(scope) {
  try {
    const ct = String(document.contentType || '').toLowerCase();
    if (ct !== 'text/html' && ct !== 'application/xhtml+xml') {
      return { status: 'unreadable' };
    }
    if (!document.body) {
      return { status: 'unreadable' };
    }

    const MAX_BLOCKS = 1200;
    const MAX_TOTAL = 120000;
    const MAX_BLOCK = 8000;
    const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'nav']);
    const FORM_TAGS = new Set(['input', 'textarea', 'select', 'option', 'button']);
    const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
    const BLOCK_TAGS = new Set([
      'p', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside',
      'figure', 'figcaption', 'dl', 'dt', 'dd', 'details', 'summary', 'address',
      'hgroup', 'search', 'hr', 'fieldset', 'legend', 'form', 'center',
    ]);

    const isFormControl = el => FORM_TAGS.has(el.localName) || !!el.isContentEditable;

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
      const cp = cs.clipPath;
      if (cp && cp !== 'none') {
        if (/^inset\(\s*(?:50%|100%)/.test(cp) || /^circle\(\s*0(?:px|%)?/.test(cp)) {
          return true;
        }
      }
      if (cs.display !== 'inline') {
        const ov = cs.overflow;
        const ovX = cs.overflowX;
        const ovY = cs.overflowY;
        const clipsX = ov === 'hidden' || ov === 'clip' || ovX === 'hidden' || ovX === 'clip';
        const clipsY = ov === 'hidden' || ov === 'clip' || ovY === 'hidden' || ovY === 'clip';
        if (clipsX || clipsY) {
          const r = el.getBoundingClientRect();
          if ((clipsX && r.width <= 1) || (clipsY && r.height <= 1)) return true;
        }
      }
      return false;
    };

    const isHidden = el => {
      if (el.hidden) return true;
      if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return true;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') {
        return true;
      }
      if (parseFloat(cs.opacity) === 0) return true;
      if (cs.display !== 'contents') {
        if (typeof el.checkVisibility === 'function') {
          if (!el.checkVisibility({
            opacityProperty: true,
            visibilityProperty: true,
            contentVisibilityAuto: false,
          })) {
            return true;
          }
        }
        if (isClippedHidden(el, cs)) return true;
      }
      return false;
    };

    const hasExcludedAncestor = el => {
      let cur = el;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        if (cur.nodeType === 1) {
          const tag = cur.localName;
          if (SKIP_TAGS.has(tag) || tag === 'iframe' || isFormControl(cur) || isHidden(cur)) {
            return true;
          }
          const parent = cur.parentElement;
          if (parent && parent.localName === 'details' && !parent.open) {
            let firstSummary = null;
            for (const ch of parent.children) {
              if (ch.localName === 'summary') { firstSummary = ch; break; }
            }
            if (cur !== firstSummary) return true;
          }
        }
        cur = cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
      }
      return false;
    };

    const childList = el => {
      if (el.localName === 'details' && !el.open) {
        for (const ch of el.children) {
          if (ch.localName === 'summary') return [ch];
        }
        return [];
      }
      if (el.localName === 'slot' && typeof el.assignedNodes === 'function') {
        const assigned = el.assignedNodes({ flatten: true });
        if (assigned.length > 0) return assigned;
      }
      if (el.shadowRoot) return el.shadowRoot.childNodes;
      return el.childNodes;
    };

    const isBlockElement = el => {
      const tag = el.localName;
      if (BLOCK_TAGS.has(tag) || HEADING_TAGS.has(tag) || tag === 'pre'
          || tag === 'blockquote' || tag === 'ul' || tag === 'ol' || tag === 'table') {
        return true;
      }
      const d = getComputedStyle(el).display;
      return d !== 'contents' && !d.startsWith('inline') && !d.startsWith('ruby');
    };

    const collapseWs = s => s.replace(/\s+/g, ' ').trim();

    let ranges = null;
    if (scope === 'selection') {
      const sel = window.getSelection ? window.getSelection() : null;
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        return { status: 'empty' };
      }
      const active = document.activeElement;
      if (active && (active.localName === 'input' || active.localName === 'textarea')) {
        const s = sel.toString();
        if (!s) return { status: 'empty' };
      }
      ranges = [];
      for (let i = 0; i < sel.rangeCount; i++) {
        const r = sel.getRangeAt(i);
        if (r.collapsed) continue;
        const anc = r.commonAncestorContainer;
        const ancEl = anc.nodeType === 1 ? anc : anc.parentElement;
        if (ancEl) {
          let cur = ancEl;
          let inForm = false;
          while (cur && cur !== document.documentElement) {
            if (isFormControl(cur)) { inForm = true; break; }
            cur = cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
          }
          if (inForm) continue;
        }
        ranges.push(r);
      }
      if (ranges.length === 0) {
        return { status: 'empty' };
      }
    }

    const intersectsSelection = node => {
      if (!ranges) return true;
      const root = node.getRootNode ? node.getRootNode() : document;
      for (const r of ranges) {
        const rRoot = r.commonAncestorContainer.getRootNode
          ? r.commonAncestorContainer.getRootNode()
          : document;
        if (rRoot === root) {
          try { if (r.intersectsNode(node)) return true; } catch {}
        } else if (node.nodeType === 1 && node.shadowRoot) {
          let host = rRoot.host;
          while (host) {
            if (host === node) return true;
            const hr = host.getRootNode ? host.getRootNode() : document;
            host = hr.host || null;
          }
        }
      }
      return false;
    };

    const readTextNode = (tn, ownerEl) => {
      if (ownerEl && parseFloat(getComputedStyle(ownerEl).fontSize) === 0) return '';
      const val = tn.nodeValue || '';
      if (!val) return '';
      if (!ranges) return val;
      const root = tn.getRootNode ? tn.getRootNode() : document;
      let out = '';
      for (const r of ranges) {
        const rRoot = r.commonAncestorContainer.getRootNode
          ? r.commonAncestorContainer.getRootNode()
          : document;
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

    const measureText = root => {
      let total = 0;
      const limit = 20000;
      const seen = new WeakSet();
      const scan = (node, owner) => {
        if (total >= limit || !node) return;
        if (node.nodeType === 3) {
          if (owner && parseFloat(getComputedStyle(owner).fontSize) === 0) return;
          const s = (node.nodeValue || '').trim();
          if (s) total += s.length;
          return;
        }
        if (node.nodeType !== 1 || seen.has(node)) return;
        seen.add(node);
        const tag = node.localName;
        if (SKIP_TAGS.has(tag) || tag === 'iframe' || isHidden(node) || isFormControl(node)) return;
        for (const ch of childList(node)) {
          scan(ch, node);
          if (total >= limit) return;
        }
      };
      scan(root, root);
      return total;
    };

    const pickRoot = () => {
      const bodyLen = measureText(document.body);
      if (bodyLen === 0) return null;
      let bestMain = null;
      let bestArticle = null;
      const candidates = document.body.querySelectorAll('main, [role="main"], article');
      for (const el of candidates) {
        if (hasExcludedAncestor(el)) continue;
        const len = measureText(el);
        if (len === 0) continue;
        if (len < 80 && len < bodyLen * 0.5) continue;
        if (el.localName === 'article') {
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
      return document.body;
    };

    const root = scope === 'selection' ? document.body : pickRoot();
    if (!root) {
      return { status: 'unreadable' };
    }

    const blocks = [];
    let totalChars = 0;
    let truncated = false;
    let frames = 0;
    let fields = 0;
    let inlineBuf = '';
    const visited = new WeakSet();

    const full = () => truncated || blocks.length >= MAX_BLOCKS || totalChars >= MAX_TOTAL;

    const pushBlock = (kind, level, text) => {
      if (!text) return;
      let rest = text;
      while (rest.length > 0) {
        if (blocks.length >= MAX_BLOCKS || totalChars >= MAX_TOTAL) {
          truncated = true;
          return;
        }
        const limit = Math.min(MAX_BLOCK, MAX_TOTAL - totalChars);
        let chunk = rest;
        let next = '';
        if (rest.length > limit) {
          chunk = rest.slice(0, limit);
          next = rest.slice(limit);
        }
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
      let out = '';
      for (const ch of childList(el)) {
        out += collectPlain(ch, preserveWs, el);
      }
      return out;
    };

    const collectPlain = (node, preserveWs, owner) => {
      if (full() || !node) return '';
      if (node.nodeType === 3) return readTextNode(node, owner);
      if (node.nodeType !== 1 || visited.has(node)) return '';
      if (!intersectsSelection(node)) return '';
      visited.add(node);
      const tag = node.localName;
      if (SKIP_TAGS.has(tag)) return '';
      if (tag === 'iframe') { frames++; return ''; }
      if (isHidden(node)) return '';
      if (isFormControl(node)) { fields++; return ''; }
      if (tag === 'br') return preserveWs ? '\n' : ' ';
      return collectChildrenPlain(node, preserveWs);
    };

    const collectQuoteChildren = (el, lines) => {
      let buf = '';
      for (const ch of childList(el)) {
        if (ch.nodeType === 1 && isBlockElement(ch)) {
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
      if (full() || !node) return '';
      if (node.nodeType === 3) return readTextNode(node, owner);
      if (node.nodeType !== 1 || visited.has(node)) return '';
      if (!intersectsSelection(node)) return '';
      visited.add(node);
      const tag = node.localName;
      if (SKIP_TAGS.has(tag)) return '';
      if (tag === 'iframe') { frames++; return ''; }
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

    const collectList = (listEl, lines, depth) => {
      if (full()) return;
      const prefix = '  '.repeat(Math.min(depth, 4)) + '- ';
      for (const ch of childList(listEl)) {
        if (full()) return;
        if (ch.nodeType !== 1 || visited.has(ch)) continue;
        if (!intersectsSelection(ch)) continue;
        const tag = ch.localName;
        if (SKIP_TAGS.has(tag)) continue;
        if (tag === 'iframe') { visited.add(ch); frames++; continue; }
        if (isHidden(ch)) { visited.add(ch); continue; }
        if (isFormControl(ch)) { visited.add(ch); fields++; continue; }
        if (tag === 'li') {
          visited.add(ch);
          let itemBuf = '';
          const nestedLists = [];
          const walkLi = (n, owner) => {
            if (full() || !n) return;
            if (n.nodeType === 3) { itemBuf += readTextNode(n, owner); return; }
            if (n.nodeType !== 1 || visited.has(n)) return;
            if (!intersectsSelection(n)) return;
            const t = n.localName;
            if (SKIP_TAGS.has(t)) { visited.add(n); return; }
            if (t === 'iframe') { visited.add(n); frames++; return; }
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
          if (itemText) lines.push(prefix + itemText);
          for (const nl of nestedLists) {
            visited.add(nl);
            collectList(nl, lines, depth + 1);
          }
        } else if (tag === 'ul' || tag === 'ol') {
          visited.add(ch);
          collectList(ch, lines, depth + 1);
        }
      }
    };

    const collectTable = tableEl => {
      const rows = [];
      const walkTable = el => {
        if (full()) return;
        for (const ch of childList(el)) {
          if (full()) return;
          if (ch.nodeType !== 1 || visited.has(ch)) continue;
          if (!intersectsSelection(ch)) continue;
          const tag = ch.localName;
          if (SKIP_TAGS.has(tag)) { visited.add(ch); continue; }
          if (tag === 'iframe') { visited.add(ch); frames++; continue; }
          if (isHidden(ch)) { visited.add(ch); continue; }
          if (isFormControl(ch)) { visited.add(ch); fields++; continue; }
          if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
            visited.add(ch);
            walkTable(ch);
          } else if (tag === 'tr') {
            visited.add(ch);
            const cells = [];
            for (const cell of childList(ch)) {
              if (cell.nodeType !== 1 || visited.has(cell)) continue;
              if (!intersectsSelection(cell)) continue;
              const ct = cell.localName;
              if (ct === 'td' || ct === 'th') {
                const txt = collapseWs(collectPlain(cell, false, cell));
                cells.push(txt);
              }
            }
            if (cells.some(c => c.length > 0)) {
              rows.push(cells.join(' | '));
            }
          }
        }
      };
      walkTable(tableEl);
      return rows.join('\n');
    };

    const walk = (node, owner) => {
      if (full() || !node) return;
      if (node.nodeType === 3) {
        inlineBuf += readTextNode(node, owner);
        return;
      }
      if (node.nodeType !== 1 || visited.has(node)) return;
      if (!intersectsSelection(node)) return;
      visited.add(node);

      const tag = node.localName;
      if (SKIP_TAGS.has(tag)) return;
      if (tag === 'iframe') { frames++; return; }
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
        collectList(node, lines, 0);
        if (lines.length > 0) pushBlock('list', null, lines.join('\n'));
        return;
      }
      if (tag === 'table') {
        flushInline();
        const text = collectTable(node);
        if (text) pushBlock('table', null, text);
        return;
      }

      const block = isBlockElement(node);
      if (block) flushInline();
      for (const ch of childList(node)) {
        walk(ch, node);
        if (full()) break;
      }
      if (block) flushInline();
    };

    visited.add(root);
    for (const ch of childList(root)) {
      walk(ch, root);
      if (full()) break;
    }
    flushInline();

    if (blocks.length === 0) {
      return { status: scope === 'selection' ? 'empty' : 'unreadable' };
    }
    return { status: 'ok', blocks, truncated, frames, fields };
  } catch {
    return { status: 'unreadable' };
  }
}"#;

const REVEAL_FN: &str = r#"function(rawNeedle) {
  try {
    const KEY = Symbol.for('nagi.reveal');
    const prev = window[KEY];
    if (prev && prev.timer) {
      clearTimeout(prev.timer);
      prev.timer = null;
    }
    if (typeof CSS !== 'undefined' && CSS.highlights) {
      try { CSS.highlights.delete('nagi-passage'); } catch {}
    }

    if (typeof rawNeedle !== 'string') return { status: 'changed' };
    const needle = rawNeedle.replace(/\s+/g, ' ').trim();
    if (!needle || !document.body) return { status: 'changed' };

    const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'iframe']);
    const FORM_TAGS = new Set(['input', 'textarea', 'select', 'option', 'button']);
    const BLOCK_TAGS = new Set([
      'p', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside',
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'ul', 'ol', 'pre', 'blockquote',
      'table', 'tr', 'td', 'th', 'dt', 'dd', 'figcaption', 'summary', 'details', 'br',
    ]);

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
      const cp = cs.clipPath;
      if (cp && cp !== 'none') {
        if (/^inset\(\s*(?:50%|100%)/.test(cp) || /^circle\(\s*0(?:px|%)?/.test(cp)) {
          return true;
        }
      }
      if (cs.display !== 'inline') {
        const ov = cs.overflow;
        const ovX = cs.overflowX;
        const ovY = cs.overflowY;
        const clipsX = ov === 'hidden' || ov === 'clip' || ovX === 'hidden' || ovX === 'clip';
        const clipsY = ov === 'hidden' || ov === 'clip' || ovY === 'hidden' || ovY === 'clip';
        if (clipsX || clipsY) {
          const r = el.getBoundingClientRect();
          if ((clipsX && r.width <= 1) || (clipsY && r.height <= 1)) return true;
        }
      }
      return false;
    };

    const isHidden = el => {
      if (el.hidden) return true;
      if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return true;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') {
        return true;
      }
      if (parseFloat(cs.opacity) === 0) return true;
      if (cs.display !== 'contents') {
        if (typeof el.checkVisibility === 'function') {
          if (!el.checkVisibility({
            opacityProperty: true,
            visibilityProperty: true,
            contentVisibilityAuto: false,
          })) {
            return true;
          }
        }
        if (isClippedHidden(el, cs)) return true;
      }
      return false;
    };

    const chars = [];
    const nodes = [];
    const offsets = [];
    let lastWasSpace = true;

    const pushSpace = (node, offset) => {
      if (!lastWasSpace) {
        chars.push(' ');
        nodes.push(node);
        offsets.push(offset);
        lastWasSpace = true;
      }
    };

    const walk = (node, owner) => {
      if (!node) return;
      if (node.nodeType === 3) {
        if (owner && parseFloat(getComputedStyle(owner).fontSize) === 0) return;
        const s = node.nodeValue || '';
        for (let i = 0; i < s.length; i++) {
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
      if (node.nodeType !== 1) return;
      const tag = node.localName;
      if (SKIP_TAGS.has(tag) || FORM_TAGS.has(tag) || node.isContentEditable) return;
      if (isHidden(node)) return;
      if (tag === 'br') { pushSpace(null, 0); return; }
      const isBlock = BLOCK_TAGS.has(tag);
      if (isBlock) pushSpace(null, 0);
      if (tag === 'details' && !node.open) {
        for (const ch of node.children) {
          if (ch.localName === 'summary') { walk(ch, node); break; }
        }
      } else {
        for (const ch of node.childNodes) walk(ch, node);
      }
      if (isBlock) pushSpace(null, 0);
    };

    walk(document.body, document.body);
    const norm = chars.join('');
    let idx = norm.indexOf(needle);
    if (idx === -1) {
      const lowerNorm = norm.toLowerCase();
      const lowerNeedle = needle.toLowerCase();
      if (lowerNorm.length === norm.length) {
        idx = lowerNorm.indexOf(lowerNeedle);
      }
    }
    if (idx === -1) return { status: 'changed' };

    let start = idx;
    const endBound = idx + needle.length;
    while (start < endBound && !nodes[start]) start++;
    let end = endBound - 1;
    while (end >= start && !nodes[end]) end--;
    if (start > end || !nodes[start] || !nodes[end]) return { status: 'changed' };

    const range = document.createRange();
    range.setStart(nodes[start], offsets[start]);
    range.setEnd(nodes[end], Math.min(offsets[end] + 1, (nodes[end].nodeValue || '').length));

    const rect = range.getBoundingClientRect();
    const targetTop = Math.max(0, window.scrollY + rect.top - window.innerHeight / 3);
    const reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    try {
      window.scrollTo({ top: targetTop, behavior: reduced ? 'auto' : 'smooth' });
    } catch {
      window.scrollTo(0, targetTop);
    }

    if (typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight === 'function') {
      let state = window[KEY];
      if (!state) {
        state = { sheet: null, timer: null };
        window[KEY] = state;
      }
      if (!state.sheet && typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in document) {
        try {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync('::highlight(nagi-passage) { background-color: #ffe08a; color: #1f1f1e; }');
          document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
          state.sheet = sheet;
        } catch {}
      }
      try {
        CSS.highlights.set('nagi-passage', new Highlight(range));
        state.timer = setTimeout(() => {
          try { CSS.highlights.delete('nagi-passage'); } catch {}
          state.timer = null;
        }, 12000);
      } catch {}
    }

    return { status: 'shown' };
  } catch {
    return { status: 'changed' };
  }
}"#;

#[tauri::command(async)]
pub fn browser_read(
    app: AppHandle,
    workspace_id: String,
    id: String,
    scope: ReadScope,
) -> Result<Option<PageCapture>> {
    let (before, w) = {
        let b = app.state::<Browser>();
        let gate = b.gate();
        if b.is_closing(&id) || gate.as_deref() != Some(workspace_id.as_str()) {
            return Err(missing());
        }
        let pages = b.pages();
        if let Some(page) = pages.get(&id) {
            if page.workspace_id != workspace_id {
                return Err(missing());
            }
            if !page.live {
                return Err(not_live());
            }
            let w = view(&app, &id).map_err(|_| not_live())?;
            let instance = page.instance;
            let navigation = page.navigation;
            let fallback_url = page.url.clone();
            let ws = page.workspace_id.clone();
            drop(pages);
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
    let js = format!("({READ_FN})({scope_json})");
    let reply = script_with_limit(&w, &js, READ_TIMEOUT, READ_MAX_BYTES);

    let after_live_url = w.url().ok().map(|u| u.to_string());
    let (after, active_ws, title) = {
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
                ),
                None => (None, active_ws, String::new()),
            },
            None => (None, active_ws, String::new()),
        }
    };
    verify_binding(&before, after.as_ref(), active_ws.as_deref())?;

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
            .filter(|p| p.workspace_id == workspace_id && p.live)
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
    // Prefer visible tabs deterministically if preferred tabId does not match.
    snapshot.sort_by(|a, b| b.4.cmp(&a.4).then_with(|| a.0.cmp(&b.0)));

    let mut live_tabs: Vec<(String, String, bool, String, Webview)> = Vec::new();
    for (id, ws, live, fallback_url, _) in snapshot {
        let Ok(w) = view(&app, &id) else { continue };
        let current_url = w.url().map(|u| u.to_string()).unwrap_or(fallback_url);
        live_tabs.push((id, ws, live, current_url, w));
    }

    let candidates: Vec<TabCandidate<'_>> = live_tabs
        .iter()
        .map(|(id, ws, live, cur_url, _)| TabCandidate {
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
    let Some((_, _, _, _, w)) = live_tabs.into_iter().find(|t| t.0 == matched_id) else {
        return not_open();
    };

    let needle = reveal_needle(&text);
    if needle.is_empty() {
        return Ok(RevealResult {
            status: RevealStatus::Changed,
            tab_id: Some(matched_id),
        });
    }

    let payload = serde_json::to_string(&needle)?
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    let js = format!("({REVEAL_FN})({payload})");
    let status = match script_with_limit(&w, &js, REVEAL_TIMEOUT, REVEAL_MAX_BYTES) {
        Ok(v) if v.get("status").and_then(Value::as_str) == Some("shown") => RevealStatus::Shown,
        _ => RevealStatus::Changed,
    };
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
            cap.blocks.iter().map(|b| b.text.chars().count()).sum::<usize>()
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
        // Multi-byte UTF-8 characters split cleanly at MAX_BLOCK_CHARS and stop at MAX_TOTAL_CHARS.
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

        // A single 18,000-char block splits into 3 blocks without truncation.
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

        // Closed / missing tab.
        assert_eq!(
            verify_binding(&base, None, Some("w1")).unwrap_err().code(),
            "page_changed"
        );
        // Navigation counter changed (full navigation or pushState).
        let mut nav_changed = base.clone();
        nav_changed.navigation = 8;
        assert_eq!(
            verify_binding(&base, Some(&nav_changed), Some("w1"))
                .unwrap_err()
                .code(),
            "page_changed"
        );
        // Committed URL changed (e.g. pushState before event).
        let mut url_changed = base.clone();
        url_changed.url = "https://example.invalid/b".into();
        assert_eq!(
            verify_binding(&base, Some(&url_changed), Some("w1"))
                .unwrap_err()
                .code(),
            "page_changed"
        );
        // Tab instance replaced.
        let mut inst_changed = base.clone();
        inst_changed.instance = 4;
        assert_eq!(
            verify_binding(&base, Some(&inst_changed), Some("w1"))
                .unwrap_err()
                .code(),
            "page_changed"
        );
        // Active workspace changed.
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
            pick_reveal_tab(
                &candidates,
                "w1",
                None,
                "https://example.invalid/different"
            ),
            None
        );
        assert_eq!(
            pick_reveal_tab(&candidates, "w1", None, "javascript:alert(1)"),
            None
        );
    }

    #[test]
    fn reveal_needle_collapses_whitespace_and_caps_at_300_chars() {
        assert_eq!(reveal_needle("  hello \n\t  world  "), "hello world");
        let long = "a ".repeat(250);
        let needle = reveal_needle(&long);
        assert_eq!(needle.chars().count(), MAX_REVEAL_NEEDLE_CHARS);
    }
}
