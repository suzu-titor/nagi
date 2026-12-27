//! The helper scripts and stand-in files that filter rules name, such as the ones that take the
//! ads out of a video's description before the player reads it. They are uBlock Origin's own,
//! from one fixed release that is checked against the digest below each time it is read. They
//! are GPL and never stored in the repository or the program.
use super::{http, lists};
use crate::error::{AppError, Result};
use adblock::resources::{MimeType, PermissionMask, Resource, ResourceType};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use regex::Regex;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{Cursor, Read},
    path::{Path, PathBuf},
    sync::LazyLock,
};

pub const VERSION: &str = "1.78.2";
pub const URL: &str =
    "https://github.com/gorhill/uBlock/releases/download/1.78.2/uBlock0_1.78.2.chromium.zip";
const DIGEST: &str = "2473a5c2dea1258df5e509a0ae952d605c970ceaa22170e9e6e3e01fd97a8863";
const MAX_FILE: u64 = 1024 * 1024;

/// What only uBlock's own lists may use, for example to change what a site's server answers.
pub const TRUSTED: PermissionMask = PermissionMask::from_bits(1);

pub fn path(data: &Path) -> PathBuf {
    lists::shield_dir(data).join(format!("helpers-{VERSION}.zip"))
}

fn whole(bytes: &[u8]) -> bool {
    format!("{:x}", Sha256::digest(bytes)) == DIGEST
}

/// Fetches the release when it is missing. True when it is new.
pub fn fetch(data: &Path) -> Result<bool> {
    let path = path(data);
    if path.exists() {
        return Ok(false);
    }
    let bytes = http::get_url(URL)?;
    if !whole(&bytes) {
        return Err(AppError::Invalid(
            "Mist's helper scripts were not what they should be, so they were not kept.".into(),
        ));
    }
    lists::write_atomic(&path, &bytes)?;
    // Those of an earlier version have no more use.
    for old in fs::read_dir(lists::shield_dir(data))?.flatten() {
        let name = old.file_name().to_string_lossy().into_owned();
        if name.starts_with("helpers-") && old.path() != path {
            let _ = fs::remove_file(old.path());
        }
    }
    Ok(true)
}

/// Everything in the kept release that a rule can name. Nothing if it is missing or changed.
pub fn load(data: &Path) -> Vec<Resource> {
    let Ok(bytes) = fs::read(path(data)) else {
        return Vec::new();
    };
    if !whole(&bytes) {
        let _ = fs::remove_file(path(data));
        return Vec::new();
    }
    read(&bytes).unwrap_or_default()
}

fn read(bytes: &[u8]) -> Option<Vec<Resource>> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).ok()?;
    let mut scripts = Vec::new();
    let mut files = HashMap::new();
    let mut map = String::new();
    for i in 0..zip.len() {
        let mut file = zip.by_index(i).ok()?;
        let name = file.name().ok()?.into_owned();
        let Some((_, inside)) = name.split_once('/') else {
            continue;
        };
        let stand_in = inside.strip_prefix("web_accessible_resources/");
        let script = (inside.starts_with("js/resources/") && inside.ends_with(".js"))
            || ["js/urlskip.js", "js/jsonpath.js", "js/arglist-parser.js"].contains(&inside);
        let is_map = inside == "js/redirect-resources.js";
        if !(script || is_map || stand_in.is_some_and(|n| !n.is_empty())) {
            continue;
        }
        let mut content = Vec::new();
        file.by_ref()
            .take(MAX_FILE)
            .read_to_end(&mut content)
            .ok()?;
        if let Some(name) = stand_in {
            files.insert(name.to_owned(), content);
        } else if is_map {
            map = String::from_utf8(content).ok()?;
        } else {
            scripts.push(String::from_utf8(content).ok()?);
        }
    }
    let mut all = stand_ins(&map, &files);
    all.extend(scriptlets(&scripts));
    Some(all)
}

fn quoted(text: &str) -> Vec<String> {
    static QUOTED: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"'([^'\n]*)'").expect("a fixed pattern"));
    QUOTED
        .captures_iter(text)
        .map(|c| c[1].to_owned())
        .collect()
}

/// The files that a page gets in place of an ad's own.
fn stand_ins(map: &str, files: &HashMap<String, Vec<u8>>) -> Vec<Resource> {
    static ENTRY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?ms)^    \[ '([^']+)', \{(.*?)^    \} \]").expect("a fixed pattern")
    });
    static ALIAS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?s)alias: (\[.*?\]|'[^']*')").expect("a fixed pattern"));
    ENTRY
        .captures_iter(map)
        .filter_map(|entry| {
            let name = entry[1].to_owned();
            let content = files.get(&name)?;
            let kind = match MimeType::from_extension(&name) {
                MimeType::Unknown => MimeType::TextPlain,
                known => known,
            };
            Some(Resource {
                aliases: ALIAS
                    .captures(&entry[2])
                    .map(|a| quoted(&a[1]))
                    .unwrap_or_default(),
                kind: ResourceType::Mime(kind),
                content: STANDARD.encode(content),
                dependencies: Vec::new(),
                permission: PermissionMask::default(),
                name,
            })
        })
        .collect()
}

/// The scripts. Each is a function of its own, and says by which names rules call it and which
/// other functions it needs.
fn scriptlets(sources: &[String]) -> Vec<Resource> {
    static DECLARED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?ms)^(?:export )?((?:async )?(?:function|class) (\w+)\b.*?^\})")
            .expect("a fixed pattern")
    });
    static REGISTERED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?ms)^registerScriptlet\((\w+)\s*,\s*\{(.*?)^\}\);").expect("a fixed pattern")
    });
    static NAME: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?m)^    name: '([^']+)'").expect("a fixed pattern"));
    static LIST: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?ms)^    (aliases|dependencies): \[(.*?)\]").expect("a fixed pattern")
    });
    static WORD: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"'[^']*'|\w+").expect("a fixed pattern"));

    let mut bodies = HashMap::new();
    let mut told = Vec::new();
    for source in sources {
        // Line ends of the release's own.
        for found in DECLARED.captures_iter(source) {
            bodies.insert(found[2].to_owned(), found[1].to_owned());
        }
        for found in REGISTERED.captures_iter(source) {
            let Some(name) = NAME.captures(&found[2]).map(|n| n[1].to_owned()) else {
                continue;
            };
            told.push((found[1].to_owned(), name, found[2].to_owned()));
        }
    }
    let names: HashMap<_, _> = told
        .iter()
        .map(|(function, name, _)| (function.clone(), name.clone()))
        .collect();
    told.into_iter()
        .filter_map(|(function, name, details)| {
            let list = |which: &str| {
                LIST.captures_iter(&details)
                    .find(|l| &l[1] == which)
                    .map(|l| l[2].to_owned())
                    .unwrap_or_default()
            };
            let dependencies = WORD
                .find_iter(&list("dependencies"))
                .map(|word| match word.as_str().strip_prefix('\'') {
                    Some(name) => Some(name.trim_end_matches('\'').to_owned()),
                    None => names.get(word.as_str()).cloned(),
                })
                // One that lacks a part would fail in the page, so it is left out here.
                .collect::<Option<Vec<_>>>()?;
            let part = name.ends_with(".fn");
            Some(Resource {
                aliases: quoted(&list("aliases")),
                kind: ResourceType::Mime(if part {
                    MimeType::FnJavascript
                } else {
                    MimeType::ApplicationJavascript
                }),
                content: STANDARD.encode(bodies.get(&function)?),
                dependencies,
                permission: if details.contains("requiresTrust: true") {
                    TRUSTED
                } else {
                    PermissionMask::default()
                },
                name,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCE: &str = r"
import { registerScriptlet } from './base.js';
export function partFn(a) {
    if ( a ) {
        return 1;
    }
}
registerScriptlet(partFn, {
    name: 'part.fn',
});
/**/
export function doThing(...args) {
    partFn(args);
}
registerScriptlet(doThing , {
    name: 'do-thing.js',
    aliases: [
        'dt.js',
    ],
    requiresTrust: true,
    dependencies: [
        partFn,
    ],
});
export function lacks() {
}
registerScriptlet(lacks, {
    name: 'lacks.js',
    dependencies: [ missingFn ],
});
";

    #[test]
    fn reads_scripts_with_their_names_and_parts() {
        let all = scriptlets(&[SOURCE.into()]);
        let named = |n: &str| all.iter().find(|r| r.name == n);
        let thing = named("do-thing.js").unwrap();
        assert_eq!(thing.aliases, ["dt.js"]);
        assert_eq!(thing.dependencies, ["part.fn"]);
        assert_eq!(thing.permission.to_bits(), 1);
        let body = STANDARD.decode(&thing.content).unwrap();
        assert!(body.starts_with(b"function doThing(") && body.ends_with(b"}"));
        assert_eq!(named("part.fn").unwrap().permission.to_bits(), 0);
        assert!(named("lacks.js").is_none());
    }

    #[test]
    fn reads_the_stand_in_files() {
        let map = "export default new Map([\n    [ 'noop.js', {\n        alias: [ 'noopjs', 'x/y.js' ],\n        data: 'text',\n    } ],\n    [ 'gone.js', {\n    } ],\n    [ '1x1.gif', {\n        alias: '1x1-transparent.gif',\n    } ],\n]);\n";
        let files = HashMap::from([
            ("noop.js".to_owned(), b"(function(){})();".to_vec()),
            ("1x1.gif".to_owned(), b"GIF89a".to_vec()),
        ]);
        let all = stand_ins(map, &files);
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].aliases, ["noopjs", "x/y.js"]);
        assert_eq!(all[1].aliases, ["1x1-transparent.gif"]);
        assert_eq!(all[1].kind, ResourceType::Mime(MimeType::ImageGif));
    }

    #[test]
    fn keeps_nothing_that_was_changed() {
        let data = std::env::temp_dir().join(format!("nagi-helpers-{}", uuid::Uuid::new_v4()));
        lists::write_atomic(&path(&data), b"PK not the release").unwrap();
        assert!(load(&data).is_empty());
        assert!(!path(&data).exists());
        let _ = fs::remove_dir_all(data);
    }
}
