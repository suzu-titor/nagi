//! Brings a folder of Markdown in: an Obsidian vault, or what Notion and other programs export.
//! It only ever reads the folder. Every folder with pages in it becomes a notebook.
use super::export::{walk_markup, Markup};
use super::linked::{is_day, Choice, Field, FieldKind};
use super::*;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

const MOST_PAGES: usize = 5_000;
const MOST_FOLDERS: usize = 300;
const DEEPEST: usize = 20;
const MOST_NAMED: usize = 20;
/// Longer than this is a sentence, not something to choose from.
const LONGEST_OPTION: usize = 40;
const MOST_OPTIONS: usize = 12;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Imported {
    pub pages: usize,
    pub notebooks: usize,
    /// Links between pages that lead to the page here.
    pub links: usize,
    /// Pictures and other files that a page shows. They stay in their folder.
    pub files: usize,
    /// Pages that could not be read, by name, the first few.
    pub left_out: Vec<String>,
    /// The first notebook, to open.
    pub notebook_id: Option<String>,
}

struct Found {
    id: String,
    /// The path from the chosen folder, without `.md`, with `/`.
    path: String,
    title: String,
    body: String,
    front: BTreeMap<String, Front>,
    created_at: i64,
    updated_at: i64,
}

#[derive(Debug, Clone, PartialEq)]
enum Front {
    One(String),
    Many(Vec<String>),
}

fn collect(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) -> Result<()> {
    if depth > DEEPEST {
        return Ok(());
    }
    let mut entries: Vec<_> = fs::read_dir(dir)?.flatten().collect();
    // The pages of a folder come before those of the folders in it.
    entries.sort_by_key(|e| {
        (
            e.path().is_dir(),
            e.file_name().to_string_lossy().to_lowercase(),
        )
    });
    for entry in entries {
        // `.obsidian`, `.trash` and the like. A link could lead out of the folder.
        let hidden = entry.file_name().to_string_lossy().starts_with('.');
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if hidden || kind.is_symlink() {
            continue;
        }
        let path = entry.path();
        if kind.is_dir() {
            collect(&path, depth + 1, out)?;
        } else if path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("md") || e.eq_ignore_ascii_case("markdown"))
        {
            out.push(path);
        }
        if out.len() > MOST_PAGES {
            return Err(AppError::Invalid(
                "That folder has more than 5,000 pages. Choose a folder inside it.".into(),
            ));
        }
    }
    Ok(())
}

/// Notion ends every name with a long id.
fn without_notion_id(name: &str) -> &str {
    match name.rsplit_once(' ') {
        Some((title, id)) if id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()) => title,
        _ => name,
    }
}

fn unquoted(text: &str) -> String {
    let text = text.trim();
    if text.starts_with('"') {
        if let Ok(plain) = serde_json::from_str(text) {
            return plain;
        }
    }
    for quote in ['"', '\''] {
        if let Some(inside) = text
            .strip_prefix(quote)
            .and_then(|rest| rest.strip_suffix(quote))
        {
            return inside.into();
        }
    }
    text.into()
}

/// YAML treats yes and no as checks. Leading zeros stay text, as in a code.
fn front_scalar(value: &str) -> String {
    let plain = unquoted(value);
    match plain.to_ascii_lowercase().as_str() {
        "yes" | "true" | "on" => "true".into(),
        "no" | "false" | "off" => "false".into(),
        _ => plain,
    }
}

fn is_plain_number(text: &str) -> bool {
    let digits = text.strip_prefix(['+', '-']).unwrap_or(text);
    if digits.starts_with('0') && digits.len() > 1 && !digits.starts_with("0.") {
        return false;
    }
    text.parse::<f64>().is_ok_and(f64::is_finite)
}

/// The properties above a page. `None` when they are more than names with values and lists,
/// so that they stay in the page as they were written.
fn read_front(text: &str) -> Option<BTreeMap<String, Front>> {
    let mut out = BTreeMap::new();
    let mut last: Option<String> = None;
    for line in text.lines() {
        if line.trim().is_empty() || line.trim_start().starts_with('#') {
            continue;
        }
        if let Some(item) = line.trim_start().strip_prefix("- ") {
            let Some(Front::Many(list)) = last.as_ref().and_then(|k| out.get_mut(k)) else {
                return None;
            };
            list.push(front_scalar(item));
            continue;
        }
        if line.starts_with(char::is_whitespace) {
            return None;
        }
        let (key, value) = line.split_once(':')?;
        let (key, value) = (unquoted(key), value.trim());
        if value.starts_with(['{', '|', '>', '&', '*']) || char_len(&key) > 80 || key.is_empty() {
            return None;
        }
        let front = match value.strip_prefix('[').and_then(|v| v.strip_suffix(']')) {
            Some(list) if !value.starts_with("[[") => Front::Many(listed(list)),
            _ if value.is_empty() => Front::Many(Vec::new()),
            _ => Front::One(front_scalar(value)),
        };
        last = Some(key.clone());
        out.insert(key, front);
    }
    out.retain(|_, front| !matches!(front, Front::Many(list) if list.is_empty()));
    Some(out)
}

/// `a, "b, c"` as the two parts it has.
fn listed(text: &str) -> Vec<String> {
    let mut parts = vec![String::new()];
    let mut inside: Option<char> = None;
    for c in text.chars() {
        match (c, inside) {
            (',', None) => parts.push(String::new()),
            (c, _) => {
                match inside {
                    Some(quote) if c == quote => inside = None,
                    None if matches!(c, '"' | '\'') => inside = Some(c),
                    _ => {}
                }
                if let Some(part) = parts.last_mut() {
                    part.push(c);
                }
            }
        }
    }
    parts
        .iter()
        .map(|p| front_scalar(p))
        .filter(|p| !p.is_empty())
        .collect()
}

const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

/// Notion writes a day as `January 3, 2025`.
fn plain_day(text: &str) -> Option<String> {
    let (month, rest) = text.split_once(' ')?;
    let (day, year) = rest.split_once(", ")?;
    let month = MONTHS.iter().position(|m| *m == month)? + 1;
    let (day, year) = (day.parse::<u8>().ok()?, year.parse::<u16>().ok()?);
    Some(format!("{year:04}-{month:02}-{day:02}"))
}

/// Notion writes the values of a page as lines under its name.
fn notion_front(body: &str) -> Option<(BTreeMap<String, Front>, String)> {
    let (top, rest) = body.split_once("\n\n").unwrap_or((body, ""));
    let mut out = BTreeMap::new();
    for line in top.lines() {
        let (key, value) = line.split_once(": ")?;
        if char_len(key) > 40 || !key.starts_with(char::is_alphabetic) {
            return None;
        }
        let value = value.trim();
        let value = match value {
            "Yes" => "true".into(),
            "No" => "false".into(),
            other => plain_day(other).unwrap_or_else(|| other.into()),
        };
        out.insert(key.into(), Front::One(value));
    }
    (!out.is_empty()).then(|| (out, rest.trim_start_matches('\n').into()))
}

/// Splits a page into its properties and its text.
fn split_front(text: &str) -> (BTreeMap<String, Front>, String) {
    let Some(rest) = text.strip_prefix("---\n") else {
        return (BTreeMap::new(), text.into());
    };
    let Some(end) = rest.find("\n---\n").or_else(|| {
        let end = rest.len().checked_sub(4)?;
        rest.ends_with("\n---").then_some(end)
    }) else {
        return (BTreeMap::new(), text.into());
    };
    let body = rest.get(end + 5..).unwrap_or("").trim_start_matches('\n');
    match read_front(&rest[..end]) {
        Some(front) => (front, body.into()),
        None => (
            BTreeMap::new(),
            format!("```yaml\n{}\n```\n\n{body}", &rest[..end]),
        ),
    }
}

fn millis(time: std::io::Result<std::time::SystemTime>, or: i64) -> i64 {
    time.ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .and_then(|d| i64::try_from(d.as_millis()).ok())
        .unwrap_or(or)
}

fn read_page(path: &Path, root: &Path, now: i64) -> Option<Found> {
    let meta = fs::metadata(path).ok()?;
    if meta.len() > (MAX_BODY * 4) as u64 {
        return None;
    }
    let text = String::from_utf8(fs::read(path).ok()?).ok()?;
    let text = text.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let stem = path.file_stem()?.to_string_lossy();
    let notion = without_notion_id(&stem).len() < stem.len();
    let mut title: String = without_notion_id(&stem).chars().take(MAX_TITLE).collect();
    let (mut front, body) = split_front(&text);
    // The first heading is the title Nagi wrote, even when the file name had to change.
    let mut body = match body.trim_start().strip_prefix("# ") {
        Some(rest) => {
            let (first, after) = rest.split_once('\n').unwrap_or((rest, ""));
            let heading = first.trim();
            if !heading.is_empty() {
                title = heading.chars().take(MAX_TITLE).collect();
            }
            after.trim_start_matches('\n').to_string()
        }
        None => body,
    };
    if notion && front.is_empty() {
        if let Some((values, rest)) = notion_front(&body) {
            (front, body) = (values, rest);
        }
    }
    if char_len(&body) > MAX_BODY {
        return None;
    }
    let updated_at = millis(meta.modified(), now).min(now);
    Some(Found {
        id: new_id(),
        path: slash_path(&path.with_extension(""), root),
        title,
        body,
        front,
        created_at: millis(meta.created(), updated_at).min(updated_at),
        updated_at,
    })
}

/// Finds a page by what a link calls it.
struct Names {
    paths: HashMap<String, usize>,
    stems: HashMap<String, usize>,
}

impl Names {
    fn of(pages: &[Found]) -> Self {
        let mut names = Self {
            paths: HashMap::new(),
            stems: HashMap::new(),
        };
        for (at, page) in pages.iter().enumerate() {
            let path = page.path.to_lowercase();
            let stem = path.rsplit('/').next().unwrap_or(&path).to_string();
            names.stems.entry(stem).or_insert(at);
            names.paths.insert(path, at);
        }
        names
    }

    fn find(&self, target: &str, from: &str) -> Option<usize> {
        let target = target.trim().replace('\\', "/").to_lowercase();
        let target = target
            .strip_suffix(".md")
            .or_else(|| target.strip_suffix(".markdown"))
            .unwrap_or(&target);
        if target.is_empty() {
            return None;
        }
        let from = from.to_lowercase();
        let mut parts: Vec<&str> = from.split('/').collect();
        parts.pop();
        for part in target.split('/') {
            match part {
                "." | "" => {}
                ".." => {
                    parts.pop();
                }
                other => parts.push(other),
            }
        }
        self.paths
            .get(&parts.join("/"))
            .or_else(|| self.paths.get(target))
            .or_else(|| self.stems.get(target.rsplit('/').next().unwrap_or(target)))
            .copied()
    }
}

fn percent_decoded(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = (bytes[i] == b'%')
            .then(|| text.get(i + 1..i + 3))
            .flatten()
            .and_then(|h| u8::from_str_radix(h, 16).ok());
        out.push(hex.unwrap_or(bytes[i]));
        i += if hex.is_some() { 3 } else { 1 };
    }
    String::from_utf8(out).unwrap_or_else(|_| text.into())
}

struct Counts {
    links: usize,
    files: usize,
}

fn link_to(page: &Found, words: &str) -> String {
    let words = if words.trim().is_empty() {
        &page.title
    } else {
        words
    };
    // Brackets stay: a title can hold them, and the stored link is read up to `](nagi:note/`.
    let clean: String = words
        .chars()
        .map(|c| if c == '\n' { ' ' } else { c })
        .collect();
    format!("[{}](nagi:note/{})", clean.trim(), page.id)
}

/// `[words](target)` or `[words](<target>)`. Words may hold brackets; a target may hold `)`.
fn markdown_link(rest: &str) -> Option<(&str, &str, usize)> {
    let inner = rest.strip_prefix('[')?;
    let mut from = 0;
    loop {
        let at = inner[from..].find(']')? + from;
        let after = inner.get(at + 1..)?;
        if !after.starts_with('(') {
            from = at + 1;
            continue;
        }
        let words = &inner[..at];
        if words.contains('\n') {
            return None;
        }
        let dest = &after[1..];
        let (target, used) = if let Some(angled) = dest.strip_prefix('<') {
            let end = angled.find('>')?;
            let close = angled[end + 1..].find(')')?;
            (&angled[..end], 1 + end + 1 + close + 1)
        } else {
            let mut depth = 0usize;
            let mut end = None;
            for (i, c) in dest.char_indices() {
                match c {
                    '(' => depth += 1,
                    ')' if depth == 0 => {
                        end = Some(i);
                        break;
                    }
                    ')' => depth -= 1,
                    '\n' => return None,
                    _ => {}
                }
            }
            let end = end?;
            (&dest[..end], end + 1)
        };
        // `[` + words + `]` + `(` + dest, and dest already counts its `)`.
        let whole = at + 3 + used;
        return Some((words, target, whole));
    }
}

/// `[[Page#Part|words]]` and `[words](Page.md)`, wherever they lead to a page that came along.
fn relink(
    text: &str,
    from: &str,
    pages: &[Found],
    names: &Names,
    n: &mut Counts,
    out: &mut String,
) {
    let mut rest = text;
    while let Some(at) = rest.find('[') {
        let shows = rest[..at].ends_with('!');
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        if let Some(inside) = rest
            .strip_prefix("[[")
            .and_then(|r| r.split_once("]]"))
            .map(|(inside, _)| inside)
            .filter(|i| !i.contains('\n'))
        {
            let (target, words) = inside.split_once('|').unwrap_or((inside, ""));
            // In a table the line between the two is written `\\|`.
            let target = target.trim_end_matches('\\');
            let page = target.split(['#', '^']).next().unwrap_or(target);
            match names.find(page, from) {
                Some(to) => {
                    if shows {
                        // The other page is not drawn inside this one, so it is a link.
                        out.pop();
                    }
                    n.links += 1;
                    out.push_str(&link_to(&pages[to], words));
                }
                None => {
                    n.files += usize::from(shows);
                    out.push_str(&rest[..inside.len() + 4]);
                }
            }
            rest = &rest[inside.len() + 4..];
            continue;
        }
        if let Some((words, target, whole)) = markdown_link(rest) {
            let bare = target.trim();
            let near = !bare.contains("://") && !bare.starts_with(['#', '/']);
            let path = percent_decoded(bare.split('#').next().unwrap_or(bare));
            let is_page =
                path.to_lowercase().ends_with(".md") || path.to_lowercase().ends_with(".markdown");
            match names.find(&path, from).filter(|_| near && is_page) {
                Some(to) => {
                    n.links += 1;
                    out.push_str(&link_to(&pages[to], words));
                }
                None => {
                    n.files += usize::from(shows && near);
                    out.push_str(&rest[..whole]);
                }
            }
            rest = &rest[whole..];
            continue;
        }
        out.push('[');
        rest = &rest[1..];
    }
    out.push_str(rest);
}

fn short_id() -> String {
    new_id()
        .bytes()
        .filter(u8::is_ascii_alphanumeric)
        .take(10)
        .map(char::from)
        .collect::<String>()
        .to_lowercase()
}

/// The fields that the pages of one folder share, by the names they had.
fn fields_of(pages: &[&Found]) -> Vec<(String, Field)> {
    let mut values: BTreeMap<&str, Vec<&Front>> = BTreeMap::new();
    for page in pages {
        for (key, value) in &page.front {
            if matches!(
                &*key.to_lowercase(),
                "tags" | "tag" | "cssclasses" | "cssclass"
            ) {
                continue;
            }
            values.entry(key).or_default().push(value);
        }
    }
    let mut out = Vec::new();
    for (key, all) in values.into_iter().take(24) {
        let ones: Vec<&str> = all
            .iter()
            .filter_map(|v| match v {
                Front::One(text) => Some(text.as_str()),
                Front::Many(_) => None,
            })
            .collect();
        let listed: Vec<&str> = all
            .iter()
            .flat_map(|v| match v {
                Front::Many(list) => list.iter().map(String::as_str).collect(),
                Front::One(text) => vec![text.as_str()],
            })
            .collect();
        let distinct = |of: &[&str]| {
            let mut seen: Vec<String> = Vec::new();
            for v in of {
                if !seen.iter().any(|s| s == v) {
                    seen.push((*v).into());
                }
            }
            seen
        };
        let every = |test: fn(&str) -> bool| !ones.is_empty() && ones.iter().all(|v| test(v));
        let short = |all: &[String]| all.iter().all(|v| char_len(v) <= LONGEST_OPTION);
        let (kind, names) = if ones.len() < all.len() {
            let names = distinct(&listed);
            match names.len() {
                0 => continue,
                1..=60 if short(&names) => (FieldKind::Choices, names),
                _ => (FieldKind::Text, vec![]),
            }
        } else if every(|v| matches!(v, "true" | "false")) {
            (FieldKind::Check, vec![])
        } else if every(is_plain_number) {
            (FieldKind::Number, vec![])
        } else if every(is_day) {
            (FieldKind::Date, vec![])
        } else {
            let names = distinct(&ones);
            // The same words on several pages are a choice.
            if names.len() <= MOST_OPTIONS && names.len() < ones.len() && short(&names) {
                (FieldKind::Choice, names)
            } else {
                (FieldKind::Text, vec![])
            }
        };
        let options = names
            .into_iter()
            .enumerate()
            .map(|(at, name)| Choice {
                id: short_id(),
                name,
                color: COVER_COLORS[at % COVER_COLORS.len()].into(),
            })
            .collect();
        out.push((
            key.to_string(),
            Field {
                id: short_id(),
                name: key.into(),
                kind,
                options,
            },
        ));
    }
    out
}

fn props_of(page: &Found, fields: &[(String, Field)]) -> Value {
    let mut out = Map::new();
    for (key, field) in fields {
        let Some(value) = page.front.get(key) else {
            continue;
        };
        let listed: Vec<&String> = match value {
            Front::One(text) => vec![text],
            Front::Many(list) => list.iter().collect(),
        };
        let option = |name: &str| field.options.iter().find(|o| o.name == name).map(|o| &o.id);
        let made = match field.kind {
            FieldKind::Check => json!(listed.first().is_some_and(|v| *v == "true")),
            FieldKind::Number => match listed.first().and_then(|v| v.parse::<f64>().ok()) {
                Some(n) => json!(n),
                None => continue,
            },
            FieldKind::Choice => match listed.first().and_then(|v| option(v)) {
                Some(id) => json!(id),
                None => continue,
            },
            FieldKind::Choices => {
                json!(listed.iter().filter_map(|v| option(v)).collect::<Vec<_>>())
            }
            FieldKind::Text | FieldKind::Date => {
                let text = listed
                    .iter()
                    .map(|v| v.as_str())
                    .collect::<Vec<_>>()
                    .join(", ");
                if text.is_empty() {
                    continue;
                }
                json!(text.chars().take(2_000).collect::<String>())
            }
        };
        out.insert(field.id.clone(), made);
    }
    Value::Object(out)
}

/// Tags above a page become words in it, where Nagi and Obsidian both find them.
fn tag_line(front: &BTreeMap<String, Front>) -> String {
    let words = front
        .iter()
        .filter(|(key, _)| matches!(&*key.to_lowercase(), "tags" | "tag"))
        .flat_map(|(_, value)| match value {
            Front::One(text) => text.split([',', ' ']).map(String::from).collect(),
            Front::Many(list) => list.clone(),
        });
    let tags: Vec<String> = words
        .map(|t| t.trim().trim_start_matches('#').replace(' ', "-"))
        .filter(|t| !t.is_empty())
        .map(|t| format!("#{t}"))
        .collect();
    tags.join(" ")
}

pub fn import(store: &Store, workspace_id: &str, directory: &str) -> Result<Imported> {
    let root = PathBuf::from(directory);
    if !root.is_absolute() || !root.is_dir() {
        return Err(AppError::Invalid(
            "Choose a folder with the folder picker.".into(),
        ));
    }
    let mut files = Vec::new();
    collect(&root, 0, &mut files)?;
    if files.is_empty() {
        return Err(AppError::NotFound(
            "There are no Markdown files in that folder. If it is an export from Notion, unpack it first.".into(),
        ));
    }
    let now = now_ms();
    let mut left_out = Vec::new();
    let mut pages = Vec::new();
    for file in &files {
        match read_page(file, &root, now) {
            Some(page) => pages.push(page),
            None if left_out.len() < MOST_NAMED => {
                left_out.push(slash_path(file, &root));
            }
            None => {}
        }
    }
    let names = Names::of(&pages);
    let mut counts = Counts { links: 0, files: 0 };
    let bodies: Vec<String> = pages
        .iter()
        .map(|page| {
            let mut out = String::with_capacity(page.body.len());
            walk_markup(&page.body, |kind, text| match kind {
                Markup::Text => relink(text, &page.path, &pages, &names, &mut counts, &mut out),
                _ => out.push_str(text),
            });
            let tags = tag_line(&page.front);
            if !tags.is_empty() {
                out = format!("{}\n\n{tags}\n", out.trim_end());
            }
            out.trim_start().to_string()
        })
        .collect();

    let mut folders: Vec<(String, Vec<usize>)> = Vec::new();
    for (at, page) in pages.iter().enumerate() {
        let folder = page.path.rsplit_once('/').map_or("", |(dir, _)| dir);
        match folders.iter_mut().find(|(name, _)| name == folder) {
            Some((_, list)) => list.push(at),
            None => folders.push((folder.into(), vec![at])),
        }
    }
    if folders.len() > MOST_FOLDERS {
        return Err(AppError::Invalid(
            "That folder has more than 300 folders with pages. Choose a folder inside it.".into(),
        ));
    }
    let vault = root.file_name().map_or("Imported pages".into(), |n| {
        n.to_string_lossy().into_owned()
    });

    let mut conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    let tx = conn.transaction()?;
    let mut first = None;
    for (n, (folder, list)) in folders.iter().enumerate() {
        let title = match folder.is_empty() {
            true => vault.clone(),
            // Notion names the folder of a page's subpages after the page.
            false => folder
                .split('/')
                .map(without_notion_id)
                .collect::<Vec<_>>()
                .join(" / "),
        };
        let title: String = title.chars().take(MAX_TITLE).collect();
        let cover = Cover::cloth(
            COVER_COLORS[n % COVER_COLORS.len()],
            COVER_SYMBOLS[n % COVER_SYMBOLS.len()],
        );
        // The list shows the notebook changed last first, so the first folder is the newest.
        let book = insert_notebook(&tx, workspace_id, &title, cover, now - n as i64)?;
        let inside: Vec<&Found> = list.iter().map(|at| &pages[*at]).collect();
        let fields = fields_of(&inside);
        if !fields.is_empty() {
            let plain: Vec<&Field> = fields.iter().map(|(_, f)| f).collect();
            tx.execute(
                "UPDATE notebooks SET fields = ?1 WHERE id = ?2",
                params![serde_json::to_string(&plain).unwrap_or_default(), book.id],
            )?;
        }
        for (position, at) in list.iter().enumerate() {
            let page = &pages[*at];
            tx.execute(
                "INSERT INTO notes (id, workspace_id, notebook_id, title, body, position,
                   created_at, updated_at, deleted_at, props)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9)",
                params![
                    page.id,
                    workspace_id,
                    book.id,
                    page.title,
                    bodies[*at],
                    position as i64,
                    page.created_at,
                    page.updated_at,
                    props_of(page, &fields).to_string(),
                ],
            )?;
        }
        first.get_or_insert(book.id);
    }
    tx.commit()?;
    Ok(Imported {
        pages: pages.len(),
        notebooks: folders.len(),
        links: counts.links,
        files: counts.files,
        left_out,
        notebook_id: first,
    })
}

#[tauri::command(async)]
pub fn note_import(
    store: State<'_, Store>,
    workspace_id: String,
    directory: String,
) -> Result<Imported> {
    import(&store, &workspace_id, &directory)
}
