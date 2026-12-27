//! Text of a PDF that is open in a tab. The file comes from an untrusted site,
//! so it is parsed in a second copy of Nagi (`nagi --read-pdf`) that has no
//! window and no data, and is ended when it takes too long. What it returns is
//! checked again like the reply of any page.
use super::read::{MAX_BLOCK_CHARS, MAX_TOTAL_CHARS};
use crate::error::{AppError, Result, Unread};
use pdf_extract::{output_doc_page, Document, MediaBox, OutputDev, OutputError, Transform};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    process::{Command, Stdio},
    sync::mpsc,
    time::{Duration, Instant},
};

pub const FLAG: &str = "--read-pdf";
pub(super) const MAX_PDF_BYTES: usize = 40 * 1024 * 1024;
/// A small file can unpack to a very large one.
const MAX_MEMORY: usize = 1024 * 1024 * 1024;
const PARSE_TIMEOUT: Duration = Duration::from_secs(20);
/// One page's reply. Far above what `MAX_TOTAL_CHARS` lets a page hold.
const MAX_LINE: u64 = 4 * 1024 * 1024;

/// One line of print: where it starts, how high it stands, and its words.
#[derive(Debug, Clone, PartialEq)]
struct Line {
    start: f64,
    end: f64,
    /// Distance along the page, against the reading direction: smaller is lower.
    height: f64,
    size: f64,
    turned: bool,
    text: String,
}

/// Puts the letters of one page back into lines, by where they are drawn.
#[derive(Default)]
struct Lines {
    done: Vec<Line>,
    direction: (f64, f64),
}

impl OutputDev for Lines {
    fn begin_page(
        &mut self,
        _: u32,
        _: &MediaBox,
        _: Option<(f64, f64, f64, f64)>,
    ) -> std::result::Result<(), OutputError> {
        Ok(())
    }
    fn end_page(&mut self) -> std::result::Result<(), OutputError> {
        Ok(())
    }
    fn output_character(
        &mut self,
        at: &Transform,
        width: f64,
        _: f64,
        font_size: f64,
        letters: &str,
    ) -> std::result::Result<(), OutputError> {
        let across = at.m11.hypot(at.m12);
        let size = font_size.abs() * at.m21.hypot(at.m22);
        if !(across.is_finite() && size.is_finite()) || across == 0. || size == 0. {
            return Ok(());
        }
        let (dx, dy) = (at.m11 / across, at.m12 / across);
        let start = at.m31 * dx + at.m32 * dy;
        let height = at.m32 * dx - at.m31 * dy;
        let end = start + width * font_size.abs() * across;
        let same_way = (dx - self.direction.0).abs() + (dy - self.direction.1).abs() < 0.05;
        self.direction = (dx, dy);
        if let Some(line) = self.done.last_mut().filter(|_| same_way) {
            let tall = line.size.max(size);
            let gap = start - line.end;
            // A small step up or down is a raised or lowered letter.
            if (height - line.height).abs() < tall * 0.5 && gap > -tall && gap < tall * 12. {
                if gap > tall * 0.16 && !line.text.ends_with(' ') && !letters.starts_with(' ') {
                    line.text.push(' ');
                }
                line.text.push_str(letters);
                line.end = end;
                if size > line.size {
                    (line.size, line.height) = (size, height);
                }
                return Ok(());
            }
        }
        self.done.push(Line {
            start,
            end,
            height,
            size,
            turned: dy.abs() > 0.05,
            text: letters.to_owned(),
        });
        Ok(())
    }
    fn begin_word(&mut self) -> std::result::Result<(), OutputError> {
        Ok(())
    }
    fn end_word(&mut self) -> std::result::Result<(), OutputError> {
        Ok(())
    }
    fn end_line(&mut self) -> std::result::Result<(), OutputError> {
        Ok(())
    }
}

/// The size most of the letters have.
fn usual_size(lines: &[Line]) -> f64 {
    let mut sizes: HashMap<i64, usize> = HashMap::new();
    for line in lines {
        *sizes.entry((line.size * 2.).round() as i64).or_default() += line.text.len();
    }
    let most = sizes
        .into_iter()
        .max_by_key(|&(size, letters)| (letters, size));
    most.map_or(0., |(size, _)| size as f64 / 2.)
}

const CLOSES: [char; 6] = ['.', ':', '!', '?', ';', '。'];

/// Whether `next` carries on the paragraph that ends with `last`.
fn carries_on(first: &Line, last: &Line, next: &Line) -> bool {
    if (last.size - next.size).abs() > last.size * 0.12 || last.turned != next.turned {
        return false;
    }
    let ended = last.text.trim_end().ends_with(CLOSES);
    let step = last.height - next.height;
    // Further up the page is the next column.
    if step < 0. {
        return !ended;
    }
    let indented = next.start > first.start + next.size * 0.8 && last.start <= first.start + 1.;
    let short = last.end < first.end - first.size * 4.;
    step <= last.size * 1.75 && !(ended && (indented || short))
}

fn join(paragraph: &mut String, line: &str) {
    let line = line.trim();
    let broken = paragraph.ends_with('-')
        && paragraph
            .chars()
            .rev()
            .nth(1)
            .is_some_and(char::is_alphabetic)
        && line.starts_with(char::is_lowercase);
    if broken {
        paragraph.pop();
    } else if !paragraph.is_empty() {
        paragraph.push(' ');
    }
    paragraph.push_str(line);
}

/// Blocks of one page under a heading with its number. Empty without text.
fn page_blocks(number: u32, lines: &[Line]) -> Vec<Value> {
    let lines: Vec<&Line> = lines.iter().filter(|l| !l.text.trim().is_empty()).collect();
    if lines.is_empty() {
        return Vec::new();
    }
    let usual = usual_size(&lines.iter().map(|l| (*l).clone()).collect::<Vec<_>>());
    let mut blocks = vec![json!({"kind":"heading","level":2,"text":format!("Page {number}")})];
    let mut at = 0;
    while at < lines.len() {
        let first = lines[at];
        let mut text = String::new();
        join(&mut text, &first.text);
        let mut next = at + 1;
        while next < lines.len()
            && text.len() < MAX_BLOCK_CHARS
            && carries_on(first, lines[next - 1], lines[next])
        {
            join(&mut text, &lines[next].text);
            next += 1;
        }
        let title = first.size > usual * 1.15 && text.chars().count() <= 200;
        let words = text.chars().any(char::is_alphanumeric);
        blocks.push(match title && words {
            true => json!({"kind":"heading","level":3,"text":text}),
            false => json!({"kind":"paragraph","text":text}),
        });
        at = next;
    }
    blocks
}

fn letters(blocks: &[Value]) -> usize {
    let text = |b: &Value| b["text"].as_str().map_or(0, |t| t.chars().count());
    blocks.iter().skip(1).map(text).sum()
}

/// Reads page after page and hands over what each one gives. A page that the
/// parser cannot take counts as one without text.
fn read_pages(bytes: &[u8], mut tell: impl FnMut(Value)) {
    let quietly = |work: &mut dyn FnMut()| {
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(work)).is_ok()
    };
    let mut opened = None;
    quietly(&mut || opened = Some(Document::load_mem(bytes)));
    let Some(Ok(mut doc)) = opened else {
        return tell(json!({"end":"damaged"}));
    };
    // Many files are only locked against editing, and open with no password.
    let mut open = !doc.is_encrypted();
    if !open {
        quietly(&mut || open = doc.decrypt("").is_ok());
    }
    if !open {
        return tell(json!({"end":"locked"}));
    }
    let mut total = 0;
    let mut empty = 0;
    let pages: Vec<u32> = doc.get_pages().into_keys().collect();
    for number in pages {
        let mut lines = Lines::default();
        quietly(&mut || {
            let _ = output_doc_page(&doc, &mut lines, number);
        });
        let blocks = page_blocks(number, &lines.done);
        if blocks.is_empty() {
            empty += 1;
            continue;
        }
        total += letters(&blocks);
        tell(json!({"blocks":blocks}));
        if total > MAX_TOTAL_CHARS {
            break;
        }
    }
    tell(json!({"end": if total == 0 { "scanned" } else { "done" }, "empty": empty}));
}

/// The second copy of Nagi: a PDF comes in, one line of JSON per page goes out.
pub fn run_reader() {
    std::panic::set_hook(Box::new(|_| {}));
    let mut bytes = Vec::new();
    let limit = MAX_PDF_BYTES as u64 + 1;
    if std::io::stdin()
        .take(limit)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return;
    }
    let mut out = std::io::stdout().lock();
    read_pages(&bytes, |value| {
        let _ = writeln!(out, "{value}").and_then(|()| out.flush());
    });
}

/// Puts what the reader said into the form a page's reply has.
fn collect(said: impl Iterator<Item = Value>) -> Result<Value> {
    let (mut blocks, mut truncated, mut scans) = (Vec::new(), true, 0);
    for value in said {
        if let Some(more) = value["blocks"].as_array() {
            blocks.extend(more.iter().cloned());
        }
        match value["end"].as_str() {
            None => {}
            Some("locked") => return Err(AppError::CannotRead(Unread::LockedPdf)),
            Some("scanned") => return Err(AppError::CannotRead(Unread::ScannedPdf)),
            Some("done") => {
                truncated = false;
                scans = value["empty"].as_u64().unwrap_or(0);
            }
            Some(_) => return Err(AppError::CannotRead(Unread::BadPdf)),
        }
    }
    if blocks.is_empty() {
        return Err(AppError::CannotRead(Unread::BadPdf));
    }
    Ok(json!({"status":"ok","blocks":blocks,"truncated":truncated,"scans":scans}))
}

/// Parses a PDF apart from this process. What was read in time is kept.
pub(super) fn parse(bytes: Vec<u8>) -> Result<Value> {
    let mut command = Command::new(std::env::current_exe()?);
    command
        .arg(FLAG)
        .env_clear()
        .envs(std::env::var_os("SystemRoot").map(|root| ("SystemRoot", root)))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(unix)]
    for key in ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR"] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    #[cfg(unix)]
    {
        crate::job::group(&mut command);
        crate::job::limit_memory(&mut command, MAX_MEMORY);
    }
    let mut child = command.spawn()?;
    #[cfg(windows)]
    {
        crate::job::tie(&child);
        crate::job::limit_memory(&child, MAX_MEMORY);
    }
    let (Some(mut input), Some(output)) = (child.stdin.take(), child.stdout.take()) else {
        return Err(AppError::CannotRead(Unread::BadPdf));
    };
    std::thread::spawn(move || {
        let _ = input.write_all(&bytes);
    });
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut output = BufReader::new(output);
        loop {
            let mut line = String::new();
            let read = output.by_ref().take(MAX_LINE).read_line(&mut line);
            let Ok(value) = serde_json::from_str::<Value>(&line) else {
                return;
            };
            if read.is_err() || tx.send(value).is_err() {
                return;
            }
        }
    });
    let end = Instant::now() + PARSE_TIMEOUT;
    let said = std::iter::from_fn(|| {
        rx.recv_timeout(end.saturating_duration_since(Instant::now()))
            .ok()
    });
    let reply = collect(said);
    let _ = child.kill();
    let _ = child.wait();
    reply
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A PDF with one page per text. Each line is `size x y words`.
    fn pdf(pages: &[&str]) -> Vec<u8> {
        let mut out = String::from("%PDF-1.4\n");
        let mut places = Vec::new();
        let kids: Vec<_> = (0..pages.len())
            .map(|i| format!("{} 0 R", 4 + i * 2))
            .collect();
        let mut add = |out: &mut String, body: String| {
            places.push(out.len());
            out.push_str(&format!("{} 0 obj\n{body}\nendobj\n", places.len()));
        };
        add(&mut out, "<</Type/Catalog/Pages 2 0 R>>".into());
        add(
            &mut out,
            format!(
                "<</Type/Pages/Count {}/Kids[{}]>>",
                kids.len(),
                kids.join(" ")
            ),
        );
        add(
            &mut out,
            "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>".into(),
        );
        for (i, page) in pages.iter().enumerate() {
            add(
                &mut out,
                format!("<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<</Font<</F1 3 0 R>>>>/Contents {} 0 R>>", 5 + i * 2),
            );
            let drawn: String = page
                .lines()
                .map(|line| {
                    let mut part = line.trim().splitn(4, ' ');
                    let mut take = || part.next().unwrap_or_default();
                    let (size, x, y) = (take(), take(), take());
                    format!("BT /F1 {size} Tf {x} {y} Td ({}) Tj ET\n", take())
                })
                .collect();
            add(
                &mut out,
                format!("<</Length {}>>\nstream\n{drawn}endstream", drawn.len()),
            );
        }
        let table = out.len();
        out.push_str(&format!(
            "xref\n0 {}\n0000000000 65535 f \n",
            places.len() + 1
        ));
        for place in &places {
            out.push_str(&format!("{place:010} 00000 n \n"));
        }
        out.push_str(&format!(
            "trailer\n<</Size {}/Root 1 0 R>>\nstartxref\n{table}\n%%EOF\n",
            places.len() + 1
        ));
        out.into_bytes()
    }

    fn read(bytes: &[u8]) -> Result<Vec<(String, String)>> {
        let mut said = Vec::new();
        read_pages(bytes, |v| said.push(v));
        let reply = collect(said.into_iter())?;
        let text = |v: &Value| v.as_str().unwrap_or_default().to_owned();
        let blocks = reply["blocks"].as_array().unwrap();
        Ok(blocks
            .iter()
            .map(|b| (text(&b["kind"]), text(&b["text"])))
            .collect())
    }
    fn code(bytes: &[u8]) -> &'static str {
        read(bytes).unwrap_err().code()
    }

    #[test]
    fn pages_come_with_their_numbers_titles_and_whole_paragraphs() {
        let bytes = pdf(&[
            "20 60 740 Harbour tables
             10 60 700 Water comes in twice a day and the har-
             10 60 688 bour fills within six hours of it.
             10 60 660 Boats wait outside.",
            "10 60 740 The second page.",
        ]);
        let [heading, paragraph] = ["heading", "paragraph"].map(String::from);
        assert_eq!(
            read(&bytes).unwrap(),
            [
                (heading.clone(), "Page 1".into()),
                (heading.clone(), "Harbour tables".into()),
                (
                    paragraph.clone(),
                    "Water comes in twice a day and the harbour fills within six hours of it."
                        .into()
                ),
                (paragraph.clone(), "Boats wait outside.".into()),
                (heading, "Page 2".into()),
                (paragraph, "The second page.".into()),
            ]
        );
    }

    #[test]
    fn a_sentence_carries_on_in_the_next_column() {
        let bytes = pdf(&["10 60 100 The tide turns when the
             10 320 740 moon has passed."]);
        assert_eq!(
            read(&bytes).unwrap()[1].1,
            "The tide turns when the moon has passed."
        );
    }

    #[test]
    fn a_scan_a_broken_file_and_something_else_each_say_what_they_are() {
        assert_eq!(code(&pdf(&["", ""])), "pdf_scanned");
        assert_eq!(
            code(b"%PDF-1.4\nnothing that follows is a file"),
            "pdf_damaged"
        );
        assert_eq!(code(b""), "pdf_damaged");
        let bytes = pdf(&["10 60 740 Words."]);
        for cut in [40, 200, bytes.len() / 2] {
            // Whatever comes of half a file, it is not a crash.
            let _ = read(&bytes[..cut]);
        }
    }

    #[test]
    fn a_long_file_stops_at_the_limit_and_pages_without_text_are_counted() {
        let mut said = Vec::new();
        read_pages(&pdf(&["10 60 740 Words.", "", ""]), |v| said.push(v));
        assert_eq!(collect(said.into_iter()).unwrap()["scans"], 2);
        // A reader that was stopped never says it is done.
        let cut = collect([json!({"blocks":[{"kind":"paragraph","text":"a"}]})].into_iter());
        assert_eq!(cut.unwrap()["truncated"], true);
    }
}
