//! Writes notebook pages as Markdown files. Citations and note links are
//! rewritten only outside code, so a sample in a fence stays as typed.
use super::{format_utc, format_utc_date, Note, PageSource};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

/// What becomes of a page's sources in its file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportSources {
    /// Markdown footnotes where a source is cited.
    Footnotes,
    /// Plain numbers, and one numbered list at the end.
    List,
    /// The text alone.
    None,
}

/// A page that is written along: what it is called, and where its file is.
pub struct Exported {
    pub title: String,
    pub path: String,
}

pub fn export_markdown(
    note: &Note,
    pages: &HashMap<String, Exported>,
    self_path: &str,
    style: ExportSources,
) -> String {
    let cited = cited_ids(&note.body, &note.sources);
    let numbers = match style {
        ExportSources::Footnotes => footnote_numbers(&note.body, &cited),
        _ => cited.iter().cloned().zip(1..).collect(),
    };
    let body = rewrite_body(note, &numbers, pages, self_path, style);
    let mut out = String::new();
    let heading = if note.title.trim().is_empty() {
        "Untitled"
    } else {
        note.title.trim()
    };
    out.push_str("# ");
    out.push_str(heading);
    out.push_str("\n\n");

    let (used, unused): (Vec<_>, Vec<_>) = note
        .sources
        .iter()
        .partition(|source| cited.contains(&source.id));
    let footnotes = style == ExportSources::Footnotes;
    // A migrated page with one unused source still reads like the old export.
    let old = footnotes && used.is_empty() && unused.len() == 1;
    if old {
        write_old_source(&mut out, unused[0]);
    }

    out.push_str(&body);
    if !body.ends_with('\n') {
        out.push('\n');
    }

    let in_order = cited
        .iter()
        .filter_map(|id| used.iter().find(|source| source.id == *id));
    match style {
        ExportSources::Footnotes => {
            if !cited.is_empty() {
                out.push('\n');
            }
            for source in in_order {
                out.push_str(&footnote_line(numbers[&source.id], source));
                out.push('\n');
            }
            if !old && !unused.is_empty() {
                out.push_str("\nSources\n");
                for source in unused {
                    out.push_str(&format!("- {}\n", source_summary(source)));
                }
            }
        }
        ExportSources::List if !note.sources.is_empty() => {
            out.push_str("\n## Sources\n\n");
            for (at, source) in in_order.chain(unused.iter()).enumerate() {
                out.push_str(&format!("{}. {}\n", at + 1, source_summary(source)));
            }
        }
        ExportSources::List | ExportSources::None => {}
    }
    out
}

/// A file or note that Nagi kept has an address only Nagi understands.
fn web_address(source: &PageSource) -> Option<&str> {
    Some(source.url.as_str()).filter(|url| !url.starts_with("nagi:"))
}

fn write_old_source(out: &mut String, source: &PageSource) {
    out.push_str("Source: ");
    if source.title.trim().is_empty() {
        out.push_str(&source.url);
    } else {
        out.push_str(source.title.trim());
        if let Some(url) = web_address(source) {
            out.push_str("\nURL: ");
            out.push_str(url);
        }
    }
    out.push('\n');
    if source.captured_at > 0 {
        out.push_str("Captured: ");
        out.push_str(&format_utc(source.captured_at));
        out.push('\n');
    }
    if let Some(excerpt) = plain_export_text(source.excerpt.as_deref().unwrap_or("")) {
        out.push_str("Passage: ");
        out.push_str(&excerpt);
        out.push('\n');
    }
    out.push('\n');
}

fn footnote_line(number: usize, source: &PageSource) -> String {
    format!("[^{number}]: {}", source_summary(source))
}

fn source_summary(source: &PageSource) -> String {
    let title = if source.title.trim().is_empty() {
        source.url.as_str()
    } else {
        source.title.trim()
    };
    let mut out = String::new();
    out.push_str(&plain_export_text(title).unwrap_or_else(|| source.url.clone()));
    out.push('.');
    if let Some(excerpt) = plain_export_text(source.excerpt.as_deref().unwrap_or("")) {
        out.push_str(" \"");
        out.push_str(&excerpt);
        out.push_str(".\"");
    }
    if let Some(url) = web_address(source) {
        out.push_str(&format!(" <{url}>"));
    }
    if source.captured_at > 0 {
        out.push_str(" Captured ");
        out.push_str(&format_utc_date(source.captured_at));
        out.push('.');
    }
    out
}

fn plain_export_text(text: &str) -> Option<String> {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        None
    } else {
        Some(escape_export_text(&collapsed))
    }
}

fn escape_export_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        if matches!(ch, '\\' | '`' | '[' | '<') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

fn cited_ids(body: &str, sources: &[PageSource]) -> Vec<String> {
    let known: HashSet<&str> = sources.iter().map(|source| source.id.as_str()).collect();
    let mut ordered = Vec::new();
    walk_markup(body, |kind, text| {
        if kind == Markup::Citation {
            if let Some(id) = citation_id(text) {
                if known.contains(id) && !ordered.iter().any(|seen| seen == id) {
                    ordered.push(id.to_string());
                }
            }
        }
    });
    ordered
}

fn footnote_numbers(body: &str, cited: &[String]) -> HashMap<String, usize> {
    let used = used_numeric_footnotes(body);
    let mut next = 1;
    let mut numbers = HashMap::new();
    for id in cited {
        while used.contains(&next) {
            next += 1;
        }
        numbers.insert(id.clone(), next);
        next += 1;
    }
    numbers
}

fn used_numeric_footnotes(body: &str) -> HashSet<usize> {
    let mut used = HashSet::new();
    walk_markup(body, |kind, text| {
        if kind != Markup::Text {
            return;
        }
        let bytes = text.as_bytes();
        let mut i = 0;
        while i + 2 < bytes.len() {
            if bytes[i] == b'[' && bytes[i + 1] == b'^' {
                let mut j = i + 2;
                while j < bytes.len() && bytes[j].is_ascii_digit() {
                    j += 1;
                }
                if j > i + 2 && j < bytes.len() && bytes[j] == b']' {
                    if let Ok(number) = text[i + 2..j].parse::<usize>() {
                        used.insert(number);
                    }
                    i = j + 1;
                    continue;
                }
            }
            i += 1;
        }
    });
    used
}

fn rewrite_body(
    note: &Note,
    numbers: &HashMap<String, usize>,
    pages: &HashMap<String, Exported>,
    self_path: &str,
    style: ExportSources,
) -> String {
    let mut out = String::new();
    walk_markup(&note.body, |kind, text| match kind {
        Markup::Text | Markup::Code => out.push_str(text),
        Markup::Citation => {
            // Only sources of this page have a number.
            let Some(number) = citation_id(text).and_then(|id| numbers.get(id)) else {
                out.push_str(text);
                return;
            };
            match style {
                ExportSources::Footnotes => out.push_str(&format!("[^{number}]")),
                ExportSources::List => out.push_str(&format!("[{number}]")),
                ExportSources::None => {
                    if out.ends_with(' ') {
                        out.pop();
                    }
                }
            }
        }
        Markup::NoteLink => {
            if let Some(link) = parse_note_link(text) {
                let page = pages.get(link.id);
                let title = page.map(|p| link_words(&p.title)).unwrap_or_default();
                // As in the app: what the page is called now, unless the words were chosen.
                let keeps = !link.words.trim().is_empty() && (link.own || title.is_empty());
                let words = if keeps { link.words } else { &title };
                let words = if words.is_empty() { "Untitled" } else { words };
                if let Some(page) = page {
                    out.push('[');
                    out.push_str(words);
                    out.push_str("](<");
                    out.push_str(&encode_rel_path(&relative_link(self_path, &page.path)));
                    out.push_str(">)");
                } else {
                    out.push_str(words);
                }
            } else {
                out.push_str(text);
            }
        }
    });
    out
}

fn relative_link(from_file: &str, to_file: &str) -> String {
    let from_dir = from_file.rsplit_once('/').map(|(dir, _)| dir).unwrap_or("");
    let to_dir = to_file.rsplit_once('/').map(|(dir, _)| dir).unwrap_or("");
    let to_name = to_file
        .rsplit_once('/')
        .map(|(_, name)| name)
        .unwrap_or(to_file);
    if from_dir == to_dir {
        return to_name.to_string();
    }
    if from_dir.is_empty() {
        return to_file.to_string();
    }
    if to_dir.is_empty() {
        return format!("../{to_name}");
    }
    format!("../{to_dir}/{to_name}")
}

fn encode_rel_path(path: &str) -> String {
    path.split('/')
        .map(encode_path_part)
        .collect::<Vec<_>>()
        .join("/")
}

fn encode_path_part(part: &str) -> String {
    let mut out = String::new();
    for byte in part.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Markup {
    Text,
    Code,
    Citation,
    NoteLink,
}

fn citation_id(token: &str) -> Option<&str> {
    let id = token.strip_prefix("[^")?.strip_suffix(']')?;
    if valid_source_id(id) {
        Some(id)
    } else {
        None
    }
}

/// What stands after the id of a link whose words someone chose. The page keeps them, also
/// when the page it leads to gets another name.
const OWN: &str = " \"own\"";

pub(super) struct NoteLink<'a> {
    pub words: &'a str,
    pub id: &'a str,
    pub own: bool,
}

pub(super) fn parse_note_link(token: &str) -> Option<NoteLink<'_>> {
    let (words, rest) = token.strip_prefix('[')?.split_once("](nagi:note/")?;
    let target = rest.strip_suffix(')')?;
    let id = target.strip_suffix(OWN).unwrap_or(target);
    (!id.is_empty()).then_some(NoteLink {
        words,
        id,
        own: id.len() < target.len(),
    })
}

/// The words of a link end within this many bytes, so that a line of brackets stays quick.
const MOST_WORDS: usize = 2_000;

/// Words that can stand in a link: brackets would end them early.
pub(super) fn link_words(text: &str) -> String {
    let clean = text.replace(['[', ']', '\\', '\n'], " ");
    clean.trim().into()
}

pub(super) fn note_link(id: &str, words: &str, own: bool) -> String {
    let own = if own { OWN } else { "" };
    format!("[{}](nagi:note/{id}{own})", link_words(words))
}

pub fn valid_source_id(id: &str) -> bool {
    let len = id.len();
    (6..=12).contains(&len)
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

pub(super) fn walk_markup(body: &str, mut emit: impl FnMut(Markup, &str)) {
    let bytes = body.as_bytes();
    let mut i = 0;
    let mut text_start = 0;
    let mut fence: Option<(u8, usize)> = None;

    while i < bytes.len() {
        if at_line_start(bytes, i) {
            if let Some((marker, len)) = fence_at(bytes, i) {
                match fence {
                    None => {
                        flush_text(body, text_start, i, &mut emit);
                        let end = line_end(bytes, i);
                        emit(Markup::Code, &body[i..end]);
                        fence = Some((marker, len));
                        i = end;
                        text_start = i;
                        continue;
                    }
                    Some((open, open_len)) if marker == open && len >= open_len => {
                        let end = line_end(bytes, i);
                        emit(Markup::Code, &body[text_start..end]);
                        fence = None;
                        i = end;
                        text_start = i;
                        continue;
                    }
                    Some(_) => {}
                }
            }
        }

        if fence.is_some() {
            i += 1;
            continue;
        }

        if bytes[i] == b'`' {
            if let Some(end) = inline_code_end(bytes, i) {
                flush_text(body, text_start, i, &mut emit);
                emit(Markup::Code, &body[i..end]);
                i = end;
                text_start = i;
                continue;
            }
        }

        if bytes[i] == b'[' {
            if let Some(end) = citation_end(bytes, i) {
                flush_text(body, text_start, i, &mut emit);
                emit(Markup::Citation, &body[i..end]);
                i = end;
                text_start = i;
                continue;
            }
            if let Some(end) = note_link_end(bytes, i) {
                flush_text(body, text_start, i, &mut emit);
                emit(Markup::NoteLink, &body[i..end]);
                i = end;
                text_start = i;
                continue;
            }
        }

        i += 1;
    }
    match fence {
        // A fence without an end goes on to the end of the page.
        Some(_) if text_start < bytes.len() => emit(Markup::Code, &body[text_start..]),
        _ => flush_text(body, text_start, bytes.len(), &mut emit),
    }
}

fn flush_text(body: &str, start: usize, end: usize, emit: &mut impl FnMut(Markup, &str)) {
    if start < end {
        emit(Markup::Text, &body[start..end]);
    }
}

fn at_line_start(bytes: &[u8], i: usize) -> bool {
    i == 0 || bytes[i - 1] == b'\n'
}

fn line_end(bytes: &[u8], i: usize) -> usize {
    bytes[i..]
        .iter()
        .position(|b| *b == b'\n')
        .map(|offset| i + offset + 1)
        .unwrap_or(bytes.len())
}

fn fence_at(bytes: &[u8], i: usize) -> Option<(u8, usize)> {
    let mut j = i;
    let mut spaces = 0;
    while j < bytes.len() && bytes[j] == b' ' && spaces < 3 {
        j += 1;
        spaces += 1;
    }
    if j >= bytes.len() {
        return None;
    }
    let marker = bytes[j];
    if marker != b'`' && marker != b'~' {
        return None;
    }
    let mut len = 0;
    while j < bytes.len() && bytes[j] == marker {
        j += 1;
        len += 1;
    }
    if len >= 3 {
        Some((marker, len))
    } else {
        None
    }
}

fn inline_code_end(bytes: &[u8], start: usize) -> Option<usize> {
    let mut n = 0;
    while start + n < bytes.len() && bytes[start + n] == b'`' {
        n += 1;
    }
    if n == 0 {
        return None;
    }
    let mut i = start + n;
    while i < bytes.len() {
        if bytes[i] == b'\n' {
            let mut j = i + 1;
            if j < bytes.len() && bytes[j] == b'\r' {
                j += 1;
            }
            if j >= bytes.len() || bytes[j] == b'\n' {
                return None;
            }
        }
        if bytes[i] == b'`' {
            let mut m = 0;
            while i + m < bytes.len() && bytes[i + m] == b'`' {
                m += 1;
            }
            if m == n {
                return Some(i + m);
            }
            i += m;
        } else {
            i += 1;
        }
    }
    None
}

fn citation_end(bytes: &[u8], start: usize) -> Option<usize> {
    if start + 3 >= bytes.len() || bytes[start + 1] != b'^' {
        return None;
    }
    let mut i = start + 2;
    while i < bytes.len() && (bytes[i].is_ascii_lowercase() || bytes[i].is_ascii_digit()) {
        i += 1;
    }
    if i < bytes.len()
        && bytes[i] == b']'
        && valid_source_id(std::str::from_utf8(&bytes[start + 2..i]).ok()?)
    {
        Some(i + 1)
    } else {
        None
    }
}

fn note_link_end(bytes: &[u8], start: usize) -> Option<usize> {
    let close = words_end(bytes, start)?;
    let rest = bytes[close..].strip_prefix(b"](nagi:note/")?;
    let id = rest
        .iter()
        .position(|b| matches!(b, b')' | b' ' | b'/' | b']' | b'\n'))?;
    let after = &rest[id..];
    let own = after.strip_prefix(OWN.as_bytes());
    let whole = bytes.len() - own.unwrap_or(after).len() + 1;
    (id > 0 && own.unwrap_or(after).starts_with(b")")).then_some(whole)
}

/// The `]` that closes the words of a link opened at `start`. Words may hold pairs of brackets,
/// but the `[ ]` of a task is closed before the link behind it begins.
pub(super) fn words_end(bytes: &[u8], start: usize) -> Option<usize> {
    let mut depth = 0usize;
    for (at, b) in bytes.iter().enumerate().skip(start).take(MOST_WORDS) {
        match b {
            b'[' => depth += 1,
            b']' if depth == 1 => return Some(at),
            b']' => depth = depth.checked_sub(1)?,
            b'\n' => return None,
            _ if depth == 0 => return None,
            _ => {}
        }
    }
    None
}
