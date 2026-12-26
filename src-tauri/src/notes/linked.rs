//! Pages as a web: which page points to which, what they are tagged with, where a page is
//! mentioned, and the values a page has for the fields of its notebook.
use super::export::{parse_note_link, valid_source_id, walk_markup, Markup};
use super::*;
use serde_json::{Map, Value};

const MAX_PROPS: usize = 32_000;
const MAX_FIELDS: usize = 24;
const MAX_OPTIONS: usize = 60;
const MAX_NAME: usize = 80;
const MAX_ARRANGEMENT: usize = 4_000;
const MOST_MENTIONS: usize = 50;
const PASSAGE: usize = 240;
/// A shorter title is in too many words to be worth looking for.
const LEAST_TITLE: usize = 3;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub id: String,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FieldKind {
    Text,
    Number,
    Date,
    Check,
    /// One of the options.
    Choice,
    /// Any number of them.
    Choices,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    pub id: String,
    pub name: String,
    pub kind: FieldKind,
    #[serde(default)]
    pub options: Vec<Choice>,
}

/// A page without its text.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageCard {
    pub id: String,
    pub notebook_id: String,
    pub title: String,
    pub position: i64,
    pub created_at: i64,
    pub updated_at: i64,
    pub tags: Vec<String>,
    /// The pages its text points to, each once.
    pub links: Vec<String>,
    pub props: Value,
    pub template: bool,
    pub day: Option<String>,
    /// Ticked tasks, and all of them.
    pub tasks: (usize, usize),
}

/// A place where another page speaks of this one.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mention {
    pub note_id: String,
    pub notebook_id: String,
    pub title: String,
    /// The line it is on, as Markdown.
    pub passage: String,
    /// False when the page only has the words, and no link.
    pub linked: bool,
    /// Where the words are in the text, counted as JavaScript does, and how they are written.
    pub at: usize,
    pub text: String,
}

fn is_tag_char(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '-' | '/')
}

/// `#tag` at the start of a line or after a space. `#12` is a number, and `# Tag` a heading.
fn tags_in(text: &str, mut found: impl FnMut(&str)) {
    let mut before: Option<char> = None;
    let mut chars = text.char_indices().peekable();
    while let Some((at, c)) = chars.next() {
        let open = before.is_none_or(|b| b.is_whitespace() || b == '(');
        before = Some(c);
        if c != '#' || !open {
            continue;
        }
        let rest = &text[at + 1..];
        let end = rest.find(|c| !is_tag_char(c)).unwrap_or(rest.len());
        let tag = rest[..end].trim_end_matches(['/', '-']);
        if tag.chars().any(|c| !c.is_ascii_digit()) && char_len(tag) <= MAX_NAME {
            found(tag);
        }
        while chars.peek().is_some_and(|(next, _)| *next < at + 1 + end) {
            before = chars.next().map(|(_, c)| c);
        }
    }
}

struct Read {
    tags: Vec<String>,
    links: Vec<String>,
    tasks: (usize, usize),
}

fn count_tasks(text: &str, tasks: &mut (usize, usize)) {
    for line in text.lines() {
        let line = line.trim_start().trim_start_matches(['>', ' ']);
        let Some(rest) = line
            .strip_prefix("- [")
            .or_else(|| line.strip_prefix("* ["))
            .or_else(|| line.strip_prefix("+ ["))
        else {
            continue;
        };
        let done = rest.starts_with("x] ") || rest.starts_with("X] ");
        if done || rest.starts_with(" ] ") {
            tasks.1 += 1;
            tasks.0 += usize::from(done);
        }
    }
}

fn read_body(body: &str) -> Read {
    let mut out = Read {
        tags: Vec::new(),
        links: Vec::new(),
        tasks: (0, 0),
    };
    // Most pages have no markup that cards care about beyond tasks.
    if !body
        .as_bytes()
        .iter()
        .any(|b| matches!(b, b'[' | b'#' | b'`' | b'~'))
    {
        count_tasks(body, &mut out.tasks);
        return out;
    }
    let start = body.as_ptr() as usize;
    walk_markup(body, |kind, text| match kind {
        Markup::Text => {
            // Text goes on after a citation or a link, where no tag can begin.
            let at = text.as_ptr() as usize - start;
            let glued = at > 0 && !text.starts_with(char::is_whitespace);
            let from = match glued && !body[..at].ends_with('\n') {
                true => text.find(char::is_whitespace).unwrap_or(text.len()),
                false => 0,
            };
            tags_in(&text[from..], |tag| {
                if !out
                    .tags
                    .iter()
                    .any(|t| t.to_lowercase() == tag.to_lowercase())
                {
                    out.tags.push(tag.into());
                }
            });
            count_tasks(text, &mut out.tasks);
        }
        Markup::NoteLink => {
            if let Some(link) = parse_note_link(text) {
                if !out.links.iter().any(|l| l == link.id) {
                    out.links.push(link.id.into());
                }
            }
        }
        Markup::Code | Markup::Citation => {}
    });
    out
}

pub(super) fn object(text: &str) -> Value {
    match serde_json::from_str(text) {
        Ok(Value::Object(map)) => Value::Object(map),
        _ => Value::Object(Map::new()),
    }
}

fn live_notebooks(conn: &Connection, workspace_id: &str) -> Result<HashSet<String>> {
    let mut ask =
        conn.prepare("SELECT id FROM notebooks WHERE workspace_id = ?1 AND deleted_at IS NULL")?;
    let ids = ask
        .query_map([workspace_id], |r| r.get(0))?
        .collect::<rusqlite::Result<HashSet<_>>>()?;
    Ok(ids)
}

/// Every page of a project, in the order of its notebook.
pub fn cards(store: &Store, workspace_id: &str) -> Result<Vec<PageCard>> {
    let conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    let live = live_notebooks(&conn, workspace_id)?;
    // Sorting 3 KB bodies in SQLite is the slow part; the index already finds the rows.
    let mut ask = conn.prepare(
        "SELECT id, notebook_id, title, position, created_at, updated_at, props, template, day, body
         FROM notes WHERE workspace_id = ?1 AND deleted_at IS NULL",
    )?;
    let mut all = ask
        .query_map([workspace_id], |r| {
            let props: String = r.get(6)?;
            let body: String = r.get(9)?;
            let Read { tags, links, tasks } = read_body(&body);
            Ok(PageCard {
                id: r.get(0)?,
                notebook_id: r.get(1)?,
                title: r.get(2)?,
                position: r.get(3)?,
                created_at: r.get(4)?,
                updated_at: r.get(5)?,
                props: object(&props),
                template: r.get(7)?,
                day: r.get(8)?,
                tags,
                links,
                tasks,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    all.retain(|card| live.contains(&card.notebook_id));
    all.sort_by(|a, b| {
        a.notebook_id
            .cmp(&b.notebook_id)
            .then(a.position.cmp(&b.position))
            .then(a.id.cmp(&b.id))
    });
    Ok(all)
}

/// Case fold for mentions. İ lowercases to i plus a combining dot, which is still the same letter.
fn folded(c: char) -> impl Iterator<Item = char> {
    c.to_lowercase().filter(|&l| l != '\u{0307}')
}

fn ascii_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric()
}

/// ASCII pages can be scanned by bytes, which is what keeps mentions cheap after every save.
fn find_words_ascii(text: &str, words: &str) -> Option<(usize, usize)> {
    let hay = text.as_bytes();
    let needle = words.as_bytes();
    if needle.is_empty() {
        return None;
    }
    let mut i = 0;
    while i + needle.len() <= hay.len() {
        let skip = hay[i..]
            .iter()
            .position(|b| b.eq_ignore_ascii_case(&needle[0]))?;
        i += skip;
        if i + needle.len() > hay.len() {
            return None;
        }
        let open = i == 0 || !ascii_word_byte(hay[i - 1]);
        if open && hay[i..i + needle.len()].eq_ignore_ascii_case(needle) {
            let end = i + needle.len();
            if end == hay.len() || !ascii_word_byte(hay[end]) {
                return Some((i, end));
            }
        }
        i += 1;
    }
    None
}

/// Where the words begin and end in the text, as whole words and whatever their case.
fn find_words(text: &str, words: &str) -> Option<(usize, usize)> {
    if text.is_ascii() && words.is_ascii() {
        return find_words_ascii(text, words);
    }
    let wanted: Vec<char> = words.chars().flat_map(folded).collect();
    let mut before: Option<char> = None;
    for (at, c) in text.char_indices() {
        let open = !before.is_some_and(char::is_alphanumeric);
        before = Some(c);
        if !open || folded(c).next() != wanted.first().copied() {
            continue;
        }
        let mut next = 0;
        let mut end = None;
        for (i, c) in text[at..].char_indices() {
            let fits = folded(c).all(|l| {
                let same = wanted.get(next) == Some(&l);
                next += 1;
                same
            });
            if !fits {
                break;
            }
            if next == wanted.len() {
                end = Some(at + i + c.len_utf8());
                break;
            }
        }
        let Some(end) = end else { continue };
        if !text[end..]
            .chars()
            .next()
            .is_some_and(char::is_alphanumeric)
        {
            return Some((at, end));
        }
    }
    None
}

/// Whether words are part of an address, an ordinary link or a tag, where a link of their own
/// would break what is there.
fn is_taken(text: &str, at: usize, end: usize) -> bool {
    let before = text[..at].rsplit('\n').next().unwrap_or("");
    let after = text[end..].split('\n').next().unwrap_or("");
    let word = before
        .rsplit(|c: char| c.is_whitespace() || c == '(')
        .next()
        .unwrap_or("");
    let label = before.rfind('[') > before.rfind(']')
        && after
            .split_once(']')
            .is_some_and(|(_, rest)| rest.starts_with(['(', ']']));
    let target = before
        .rfind("](")
        .is_some_and(|open| !before[open..].contains(')'));
    word.contains("://") || word.starts_with('#') || label || target
}

/// The first place with the words where they can become a link.
fn find_free_words(text: &str, words: &str) -> Option<(usize, usize)> {
    let mut from = 0;
    while let Some((at, end)) = find_words(&text[from..], words) {
        let (at, end) = (from + at, from + end);
        if !is_taken(text, at, end) {
            return Some((at, end));
        }
        from = end;
    }
    None
}

fn in_utf16(text: &str) -> usize {
    text.encode_utf16().count()
}

/// The line around a place, cut to a length that is quick to read.
fn line_around(body: &str, at: usize) -> String {
    let from = body[..at].rfind('\n').map_or(0, |n| n + 1);
    let to = body[at..].find('\n').map_or(body.len(), |n| at + n);
    let line = &body[from..to];
    if char_len(line) <= PASSAGE {
        return line.trim().into();
    }
    // Enough before it to make sense, and the rest after.
    let mut start = at - from;
    for _ in 0..PASSAGE / 3 {
        start = line[..start]
            .char_indices()
            .next_back()
            .map_or(0, |(i, _)| i);
    }
    let start = line[..start].rfind(' ').map_or(start, |n| n + 1);
    let cut: String = line[start..].chars().take(PASSAGE).collect();
    let lead = if start > 0 { "…" } else { "" };
    format!("{lead}{}…", cut.trim())
}

/// Who points to a page, and who has its name without a link. One place for each page.
pub fn mentions(store: &Store, workspace_id: &str, id: &str) -> Result<Vec<Mention>> {
    let conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    let page = load_note(&conn, workspace_id, id, false)?;
    let name = page.title.trim();
    let look_for_name = char_len(name) >= LEAST_TITLE;
    let live = live_notebooks(&conn, workspace_id)?;
    // Sorting 3 KB bodies in SQLite is the slow part; order them after they are read.
    let mut ask = conn.prepare(
        "SELECT id, notebook_id, title, body, updated_at
         FROM notes WHERE workspace_id = ?1 AND deleted_at IS NULL",
    )?;
    let mut notes = ask
        .query_map([workspace_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    notes.retain(|(_, notebook_id, _, _, _)| live.contains(notebook_id));
    notes.sort_by(|a, b| b.4.cmp(&a.4).then(b.0.cmp(&a.0)));
    let mut linked = Vec::new();
    let mut named = Vec::new();
    for (note_id, notebook_id, title, body, _) in notes {
        if note_id == id {
            continue;
        }
        // A page that has neither the id nor the name cannot mention this one.
        if !body.contains(id) && !(look_for_name && find_words(&body, name).is_some()) {
            continue;
        }
        let start = body.as_ptr() as usize;
        let mut link: Option<(usize, String)> = None;
        let mut words: Option<(usize, String)> = None;
        walk_markup(&body, |kind, text| {
            let at = text.as_ptr() as usize - start;
            match kind {
                Markup::NoteLink if link.is_none() => {
                    if parse_note_link(text).is_some_and(|to| to.id == id) {
                        link = Some((at, text.into()));
                    }
                }
                Markup::Text if words.is_none() && look_for_name => {
                    words = find_free_words(text, name).map(|(a, b)| (at + a, text[a..b].into()));
                }
                _ => {}
            }
        });
        let is_link = link.is_some();
        let Some((at, text)) = link.or(words) else {
            continue;
        };
        let list = if is_link { &mut linked } else { &mut named };
        if list.len() < MOST_MENTIONS {
            list.push(Mention {
                passage: line_around(&body, at),
                at: in_utf16(&body[..at]),
                note_id,
                notebook_id,
                title,
                linked: is_link,
                text,
            });
        }
        if linked.len() >= MOST_MENTIONS && named.len() >= MOST_MENTIONS {
            break;
        }
    }
    linked.append(&mut named);
    Ok(linked)
}

/* Fields and values ------------------------------------------------------ */

pub(super) fn check_fields(fields: &[Field]) -> Result<()> {
    let bad = |what: &str| Err(AppError::Invalid(what.into()));
    if fields.len() > MAX_FIELDS {
        return bad("A notebook can have up to 24 properties.");
    }
    let mut ids = HashSet::new();
    for field in fields {
        if !valid_source_id(&field.id) || !ids.insert(&field.id) {
            return bad("That property cannot be saved.");
        }
        if field.name.trim().is_empty() || char_len(&field.name) > MAX_NAME {
            return bad("Give the property a name of at most 80 letters.");
        }
        if field.options.len() > MAX_OPTIONS {
            return bad("A property can have up to 60 options.");
        }
        let mut seen = HashSet::new();
        for option in &field.options {
            if !valid_source_id(&option.id)
                || !seen.insert(&option.id)
                || option.name.trim().is_empty()
                || char_len(&option.name) > MAX_NAME
                || !COVER_COLORS.contains(&&*option.color)
            {
                return bad("That option cannot be saved.");
            }
        }
    }
    Ok(())
}

pub fn set_fields(
    store: &Store,
    workspace_id: &str,
    id: &str,
    fields: &[Field],
) -> Result<Notebook> {
    check_fields(fields)?;
    let conn = store.conn();
    load_notebook(&conn, workspace_id, id, false)?;
    conn.execute(
        "UPDATE notebooks SET fields = ?1 WHERE id = ?2",
        params![serde_json::to_string(fields).unwrap_or_default(), id],
    )?;
    load_notebook(&conn, workspace_id, id, false)
}

pub fn set_arrangement(
    store: &Store,
    workspace_id: &str,
    id: &str,
    arrangement: &Value,
) -> Result<Notebook> {
    let text = arrangement.to_string();
    if !arrangement.is_object() || text.len() > MAX_ARRANGEMENT {
        return Err(AppError::Invalid("That view cannot be saved.".into()));
    }
    let conn = store.conn();
    load_notebook(&conn, workspace_id, id, false)?;
    conn.execute(
        "UPDATE notebooks SET arrangement = ?1 WHERE id = ?2",
        params![text, id],
    )?;
    load_notebook(&conn, workspace_id, id, false)
}

fn check_props(props: &Value) -> Result<String> {
    let plain = |v: &Value| match v {
        Value::String(_) | Value::Number(_) | Value::Bool(_) => true,
        Value::Array(list) => list.iter().all(Value::is_string),
        _ => false,
    };
    let fine = props
        .as_object()
        .is_some_and(|map| map.iter().all(|(id, v)| valid_source_id(id) && plain(v)));
    let text = props.to_string();
    if !fine || text.len() > MAX_PROPS {
        return Err(AppError::Invalid("That value cannot be saved.".into()));
    }
    Ok(text)
}

/// Sets one value, or takes it away with null. The text and its date stay as they are.
pub fn set_prop(
    store: &Store,
    workspace_id: &str,
    id: &str,
    field_id: &str,
    value: Value,
) -> Result<Value> {
    let conn = store.conn();
    load_note(&conn, workspace_id, id, false)?;
    let saved: String =
        conn.query_row("SELECT props FROM notes WHERE id = ?1", [id], |r| r.get(0))?;
    let mut props = object(&saved);
    if let Some(map) = props.as_object_mut() {
        if value.is_null() {
            map.remove(field_id);
        } else {
            map.insert(field_id.into(), value);
        }
    }
    let text = check_props(&props)?;
    conn.execute("UPDATE notes SET props = ?1 WHERE id = ?2", [&text, id])?;
    Ok(props)
}

pub fn set_template(store: &Store, workspace_id: &str, id: &str, on: bool) -> Result<()> {
    let conn = store.conn();
    load_note(&conn, workspace_id, id, false)?;
    conn.execute(
        "UPDATE notes SET template = ?1 WHERE id = ?2",
        params![on, id],
    )?;
    Ok(())
}

/// What the pages of a project have for their fields, as the lines above a Markdown file that
/// Obsidian and most other programs read. Pages without a value are not in it.
pub(super) fn front_matter(
    conn: &Connection,
    workspace_id: &str,
) -> Result<HashMap<String, String>> {
    let mut ask = conn.prepare(
        "SELECT n.id, n.props, b.fields FROM notes n JOIN notebooks b ON b.id = n.notebook_id
         WHERE n.workspace_id = ?1 AND n.deleted_at IS NULL AND n.props <> '{}'",
    )?;
    let rows = ask
        .query_map([workspace_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<Vec<(String, String, String)>>>()?;
    let mut out = HashMap::new();
    for (id, props, fields) in rows {
        let props = object(&props);
        let fields: Vec<Field> = serde_json::from_str(&fields).unwrap_or_default();
        let mut lines = String::new();
        for field in &fields {
            let named = |v: &Value| {
                let id = v.as_str()?;
                let option = field.options.iter().find(|o| o.id == id)?;
                Some(quoted(&option.name))
            };
            let value = match (field.kind, &props[&field.id]) {
                (_, Value::Null) => continue,
                (FieldKind::Choice, v) => named(v),
                (FieldKind::Choices, Value::Array(list)) => {
                    let names: Vec<String> = list.iter().filter_map(named).collect();
                    (!names.is_empty()).then(|| format!("[{}]", names.join(", ")))
                }
                (_, Value::String(text)) if text.is_empty() => None,
                (FieldKind::Date, Value::String(day)) if is_day(day) => Some(day.clone()),
                (_, Value::String(text)) => Some(quoted(text)),
                (_, Value::Number(n)) => n.as_f64().map(|n| n.to_string()),
                (_, Value::Bool(on)) => Some(on.to_string()),
                _ => None,
            };
            if let Some(value) = value {
                lines.push_str(&format!("{}: {value}\n", quoted(&field.name)));
            }
        }
        if !lines.is_empty() {
            out.insert(id, format!("---\n{lines}---\n\n"));
        }
    }
    Ok(out)
}

/// Text for a YAML line. Quotes only where a plain word would be read as something else.
fn quoted(text: &str) -> String {
    let word = |c: char| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '/' | '.');
    let plain = text.chars().all(word)
        && text.starts_with(char::is_alphabetic)
        && !text.ends_with(' ')
        && !matches!(
            &*text.to_lowercase(),
            "true" | "false" | "yes" | "no" | "on" | "off" | "null" | "y" | "n"
        );
    match plain {
        true => text.into(),
        // JSON is YAML too.
        false => Value::from(text).to_string(),
    }
}

/* Daily pages ------------------------------------------------------------ */

pub(super) fn is_day(day: &str) -> bool {
    let b = day.as_bytes();
    b.len() == 10
        && b.iter().enumerate().all(|(i, c)| match i {
            4 | 7 => *c == b'-',
            _ => c.is_ascii_digit(),
        })
}

/// The page of a day. It is made on the first look, in the notebook for daily pages, which is
/// made with it when there is none.
pub fn daily(
    store: &Store,
    workspace_id: &str,
    day: &str,
    title: &str,
    body: &str,
) -> Result<Note> {
    if !is_day(day) {
        return Err(AppError::Invalid("That is not a day.".into()));
    }
    check_title(title)?;
    check_body(body)?;
    let mut conn = store.conn();
    require_workspace(&conn, workspace_id)?;
    let there: Option<String> = conn
        .query_row(
            "SELECT n.id FROM notes n JOIN notebooks b ON b.id = n.notebook_id
             WHERE n.workspace_id = ?1 AND n.day = ?2
               AND n.deleted_at IS NULL AND b.deleted_at IS NULL
             ORDER BY n.created_at LIMIT 1",
            [workspace_id, day],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(id) = there {
        return load_note(&conn, workspace_id, &id, false);
    }
    let now = now_ms();
    let tx = conn.transaction()?;
    let book: Option<String> = tx
        .query_row(
            "SELECT id FROM notebooks
             WHERE workspace_id = ?1 AND daily = 1 AND deleted_at IS NULL
             ORDER BY created_at LIMIT 1",
            [workspace_id],
            |r| r.get(0),
        )
        .optional()?;
    let book = match book {
        Some(id) => id,
        None => {
            let cover = Cover::cloth("slate", "lamp");
            let made = insert_notebook(&tx, workspace_id, "Daily pages", cover, now)?;
            tx.execute("UPDATE notebooks SET daily = 1 WHERE id = ?1", [&made.id])?;
            made.id
        }
    };
    // The newest day comes first.
    let mut ids = live_ids(&tx, &book)?;
    let id = new_id();
    tx.execute(
        "INSERT INTO notes (id, workspace_id, notebook_id, title, body, position, created_at,
           updated_at, deleted_at, day)
         VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?6, NULL, ?7)",
        params![id, workspace_id, book, title, body, now, day],
    )?;
    ids.insert(0, id.clone());
    write_positions(&tx, &ids)?;
    touch_notebook(&tx, &book, now)?;
    tx.commit()?;
    load_note(&conn, workspace_id, &id, false)
}

/* Commands --------------------------------------------------------------- */

#[tauri::command(async)]
pub fn note_cards(store: State<'_, Store>, workspace_id: String) -> Result<Vec<PageCard>> {
    cards(&store, &workspace_id)
}

#[tauri::command(async)]
pub fn note_mentions(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
) -> Result<Vec<Mention>> {
    mentions(&store, &workspace_id, &id)
}

#[tauri::command(async)]
pub fn note_set_prop(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    field_id: String,
    value: Value,
) -> Result<Value> {
    set_prop(&store, &workspace_id, &id, &field_id, value)
}

#[tauri::command(async)]
pub fn note_set_template(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    template: bool,
) -> Result<()> {
    set_template(&store, &workspace_id, &id, template)
}

#[tauri::command(async)]
pub fn note_daily(
    store: State<'_, Store>,
    workspace_id: String,
    day: String,
    title: String,
    body: String,
) -> Result<Note> {
    daily(&store, &workspace_id, &day, &title, &body)
}

#[tauri::command(async)]
pub fn notebook_set_fields(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    fields: Vec<Field>,
) -> Result<Notebook> {
    set_fields(&store, &workspace_id, &id, &fields)
}

#[tauri::command(async)]
pub fn notebook_set_arrangement(
    store: State<'_, Store>,
    workspace_id: String,
    id: String,
    arrangement: Value,
) -> Result<Notebook> {
    set_arrangement(&store, &workspace_id, &id, &arrangement)
}
