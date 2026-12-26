//! The bookmarks page that every browser can write, in the form Netscape gave it.
use super::Mark;

fn plain(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let end = rest
            .char_indices()
            .take(12)
            .find(|(_, c)| *c == ';')
            .map(|(i, _)| i);
        let known = end.and_then(|end| {
            let name = &rest[1..end];
            let c = match name {
                "amp" => '&',
                "lt" => '<',
                "gt" => '>',
                "quot" => '"',
                "apos" => '\'',
                "nbsp" => ' ',
                _ => {
                    let number = name.strip_prefix('#')?;
                    let code = match number.strip_prefix(['x', 'X']) {
                        Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                        None => number.parse().ok()?,
                    };
                    char::from_u32(code)?
                }
            };
            Some((c, end + 1))
        });
        match known {
            Some((c, after)) => {
                out.push(c);
                rest = &rest[after..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn attribute(tag: &str, name: &str) -> Option<String> {
    // Capital letters keep their length in ASCII, so places in one are places in the other.
    let at = tag.to_ascii_lowercase().find(&format!("{name}=\""))? + name.len() + 2;
    let rest = tag.get(at..)?;
    Some(plain(&rest[..rest.find('"')?]))
}

pub fn marks(html: &str) -> Vec<Mark> {
    let mut all = Vec::new();
    let mut folder: Vec<Option<String>> = Vec::new();
    // The name that the next list belongs to.
    let mut named: Option<String> = None;
    let mut rest = html;
    while let Some(at) = rest.find('<') {
        rest = &rest[at + 1..];
        let Some(end) = rest.find('>') else { break };
        let (tag, after) = (&rest[..end], &rest[end + 1..]);
        rest = after;
        let kind = tag
            .split_whitespace()
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase();
        let words = || plain(&after[..after.find('<').unwrap_or(after.len())]);
        match kind.as_str() {
            "h3" => {
                // The bar is no folder of the person's.
                let own = attribute(tag, "personal_toolbar_folder").is_none();
                named = own.then(words);
            }
            "dl" => folder.push(named.take()),
            "/dl" => {
                folder.pop();
            }
            "a" => {
                if let Some(url) = attribute(tag, "href").filter(|u| u.starts_with("http")) {
                    let seconds = attribute(tag, "add_date").and_then(|d| d.parse::<i64>().ok());
                    all.push(Mark {
                        folder: folder.iter().flatten().cloned().collect(),
                        url,
                        title: words(),
                        made_at: seconds.unwrap_or(0).saturating_mul(1000),
                    });
                }
            }
            _ => {}
        }
    }
    all
}
