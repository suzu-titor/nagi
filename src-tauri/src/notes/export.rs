//! Writes notebook pages as Markdown files. Citations and note links are
//! rewritten only outside code, so a sample in a fence stays as typed.
use super::{format_utc, format_utc_date, Note, PageSource};
use std::collections::{HashMap, HashSet};

pub fn export_markdown(note: &Note, file_of: &HashMap<String, String>, self_path: &str) -> String {
    let cited = cited_ids(&note.body, &note.sources);
    let rewritten = rewrite_body(&note.body, &note.sources, &cited, file_of, self_path);
    let mut out = String::new();
    let heading = if note.title.trim().is_empty() {
        "Untitled"
    } else {
        note.title.trim()
    };
    out.push_str("# ");
    out.push_str(heading);
    out.push_str("\n\n");

    let uncited: Vec<&PageSource> = note
        .sources
        .iter()
        .filter(|source| !cited.iter().any(|id| id == &source.id))
        .collect();
    // A migrated page with one unused source still reads like the old export.
    if cited.is_empty() && uncited.len() == 1 {
        write_old_source(&mut out, uncited[0]);
    }

    out.push_str(&rewritten);
    if !rewritten.ends_with('\n') {
        out.push('\n');
    }

    if !cited.is_empty() {
        out.push('\n');
        for (index, id) in cited.iter().enumerate() {
            if let Some(source) = note.sources.iter().find(|source| source.id == *id) {
                out.push_str(&footnote_line(index + 1, source));
                out.push('\n');
            }
        }
    }

    if !(cited.is_empty() && uncited.len() == 1) && !uncited.is_empty() {
        out.push_str("\nSources\n");
        for source in uncited {
            out.push_str("- ");
            out.push_str(&source_summary(source));
            out.push('\n');
        }
    }
    out
}

fn write_old_source(out: &mut String, source: &PageSource) {
    out.push_str("Source: ");
    if source.title.trim().is_empty() {
        out.push_str(&source.url);
    } else {
        out.push_str(source.title.trim());
        out.push_str("\nURL: ");
        out.push_str(&source.url);
    }
    out.push('\n');
    if source.captured_at > 0 {
        out.push_str("Captured: ");
        out.push_str(&format_utc(source.captured_at));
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
    out.push_str(title);
    out.push('.');
    if let Some(excerpt) = source
        .excerpt
        .as_deref()
        .map(str::trim)
        .filter(|e| !e.is_empty())
    {
        out.push_str(" \"");
        out.push_str(excerpt);
        out.push_str(".\"");
    }
    out.push_str(" <");
    out.push_str(&source.url);
    out.push('>');
    if source.captured_at > 0 {
        out.push_str(" Captured ");
        out.push_str(&format_utc_date(source.captured_at));
        out.push('.');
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

fn rewrite_body(
    body: &str,
    sources: &[PageSource],
    cited: &[String],
    file_of: &HashMap<String, String>,
    self_path: &str,
) -> String {
    let numbers: HashMap<&str, usize> = cited
        .iter()
        .enumerate()
        .map(|(index, id)| (id.as_str(), index + 1))
        .collect();
    let known: HashSet<&str> = sources.iter().map(|source| source.id.as_str()).collect();
    let mut out = String::new();
    walk_markup(body, |kind, text| match kind {
        Markup::Text | Markup::Code => out.push_str(text),
        Markup::Citation => {
            if let Some(id) = citation_id(text) {
                if known.contains(id) {
                    if let Some(number) = numbers.get(id) {
                        out.push_str(&format!("[^{number}]"));
                        return;
                    }
                }
            }
            out.push_str(text);
        }
        Markup::NoteLink => {
            if let Some((title, target)) = parse_note_link(text) {
                if let Some(path) = file_of.get(target) {
                    out.push('[');
                    out.push_str(title);
                    out.push_str("](<");
                    out.push_str(&relative_link(self_path, path));
                    out.push_str(">)");
                } else {
                    out.push_str(title);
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

#[derive(Clone, Copy, PartialEq, Eq)]
enum Markup {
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

fn parse_note_link(token: &str) -> Option<(&str, &str)> {
    let rest = token.strip_prefix('[')?;
    let (title, rest) = rest.split_once("](nagi:note/")?;
    let id = rest.strip_suffix(')')?;
    if id.is_empty() {
        None
    } else {
        Some((title, id))
    }
}

pub fn valid_source_id(id: &str) -> bool {
    let len = id.len();
    (6..=12).contains(&len)
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

fn walk_markup(body: &str, mut emit: impl FnMut(Markup, &str)) {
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
                        flush_text(body, text_start, i, &mut emit);
                        let end = line_end(bytes, i);
                        emit(Markup::Code, &body[i..end]);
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
    flush_text(body, text_start, bytes.len(), &mut emit);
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
    let rest = std::str::from_utf8(&bytes[start..]).ok()?;
    if !rest.starts_with('[') {
        return None;
    }
    let close = rest.find("](nagi:note/")?;
    if rest[1..close].contains('[') {
        return None;
    }
    let after = &rest[close + "](nagi:note/".len()..];
    let end = after.find(')')?;
    if end == 0 || after[..end].contains(['/', ']', ' ']) {
        return None;
    }
    Some(start + close + "](nagi:note/".len() + end + 1)
}
