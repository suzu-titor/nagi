//! Finding files by name and searching their contents inside a project or worktree.
//! Respects `.gitignore`, stays inside the folder, caps work, and cancels on the next letter.
use crate::{
    commits,
    error::Result,
    files::{project_root, resolve},
    store::Store,
};
use serde::Serialize;
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};
use tauri::State;

const MAX_WALK_FILES: usize = 20_000;
const MAX_WALK_DEPTH: usize = 24;
const MAX_FIND_RESULTS: usize = 80;
const MAX_SEARCH_RESULTS: usize = 200;
const MAX_SEARCH_FILE: u64 = 512 * 1024;
const MAX_LINE_CHARS: usize = 240;

const ALWAYS_SKIP: &[&str] = &[".git", "node_modules", "target", "dist", ".venv"];

static FIND_GEN: AtomicU64 = AtomicU64::new(0);
static SEARCH_GEN: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundLine {
    pub path: String,
    pub line: u32,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub lines: Vec<FoundLine>,
    pub cut: bool,
}

#[derive(Clone)]
struct IgnoreRule {
    negated: bool,
    dir_only: bool,
    anchored: bool,
    /// Directory prefix (POSIX style, empty for root) where this `.gitignore` lives.
    base: String,
    pattern: String,
}

fn parse_gitignore(base: &str, text: &str) -> Vec<IgnoreRule> {
    let mut rules = Vec::new();
    for raw in text.lines() {
        let line = raw.trim_end_matches('\r');
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let (negated, rest) = match trimmed.strip_prefix('!') {
            Some(r) => (true, r),
            None => (false, trimmed),
        };
        let (dir_only, rest) = match rest.strip_suffix('/') {
            Some(r) => (true, r),
            None => (false, rest),
        };
        let (leading_slash, rest) = match rest.strip_prefix('/') {
            Some(r) => (true, r),
            None => (false, rest),
        };
        if rest.is_empty() {
            continue;
        }
        let anchored = leading_slash || rest.contains('/');
        rules.push(IgnoreRule {
            negated,
            dir_only,
            anchored,
            base: base.to_string(),
            pattern: rest.to_string(),
        });
    }
    rules
}

/// Matches a glob with `*`, `?` and `**` against a POSIX relative path or segment.
fn glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    fn go(p: &[char], t: &[char]) -> bool {
        let (mut pi, mut ti) = (0, 0);
        let (mut star_p, mut star_t) = (None, 0);
        let mut star_cross = false;
        while ti < t.len() {
            if pi < p.len() && p[pi] == '*' {
                let cross = pi + 1 < p.len() && p[pi + 1] == '*';
                while pi < p.len() && p[pi] == '*' {
                    pi += 1;
                }
                // `**/` can match zero directory segments.
                if cross && pi < p.len() && p[pi] == '/' && go(&p[pi + 1..], &t[ti..]) {
                    return true;
                }
                star_p = Some(pi);
                star_t = ti;
                star_cross = cross;
            } else if pi < p.len()
                && ((p[pi] == '?' && t[ti] != '/') || p[pi].eq_ignore_ascii_case(&t[ti]))
            {
                pi += 1;
                ti += 1;
            } else if let Some(sp) = star_p {
                if !star_cross && t[star_t] == '/' {
                    return false;
                }
                star_t += 1;
                ti = star_t;
                pi = sp;
            } else {
                return false;
            }
        }
        while pi < p.len() && p[pi] == '*' {
            pi += 1;
        }
        pi == p.len()
    }
    go(&p, &t)
}

fn is_ignored(rules: &[IgnoreRule], rel: &str, is_dir: bool) -> bool {
    let mut ignored = false;
    for rule in rules {
        if rule.dir_only && !is_dir {
            continue;
        }
        let scoped = if rule.base.is_empty() {
            rel
        } else if let Some(rest) = rel
            .strip_prefix(&rule.base)
            .and_then(|r| r.strip_prefix('/'))
        {
            rest
        } else {
            continue;
        };
        let matched = if rule.anchored {
            glob_match(&rule.pattern, scoped)
        } else {
            let name = scoped.rsplit('/').next().unwrap_or(scoped);
            glob_match(&rule.pattern, name) || glob_match(&rule.pattern, scoped)
        };
        if matched {
            ignored = !rule.negated;
        }
    }
    ignored
}

fn load_rules(dir: &Path, rel: &str, out: &mut Vec<IgnoreRule>) {
    let ignore = dir.join(".gitignore");
    if let Ok(meta) = fs::symlink_metadata(&ignore) {
        if meta.is_file() && meta.len() <= 256 * 1024 {
            if let Ok(text) = fs::read_to_string(&ignore) {
                out.extend(parse_gitignore(rel, &text));
            }
        }
    }
}

/// Walks files under `root`, skipping symlinks, `.git`, and `.gitignore` matches.
fn walk_files(
    root: &Path,
    cancelled: &dyn Fn() -> bool,
    visit: &mut dyn FnMut(String, PathBuf) -> bool,
) -> bool {
    let mut rules = Vec::new();
    let exclude = root.join(".git/info/exclude");
    if let Ok(meta) = fs::symlink_metadata(&exclude) {
        if meta.is_file() && meta.len() <= 256 * 1024 {
            if let Ok(text) = fs::read_to_string(&exclude) {
                rules.extend(parse_gitignore("", &text));
            }
        }
    }
    let mut seen = 0usize;
    let mut cut = false;

    #[allow(clippy::too_many_arguments)]
    fn step(
        root: &Path,
        dir: &Path,
        rel_dir: &str,
        depth: usize,
        rules: &mut Vec<IgnoreRule>,
        seen: &mut usize,
        cut: &mut bool,
        cancelled: &dyn Fn() -> bool,
        visit: &mut dyn FnMut(String, PathBuf) -> bool,
    ) -> bool {
        if depth > MAX_WALK_DEPTH || cancelled() {
            return false;
        }
        let saved_len = rules.len();
        load_rules(dir, rel_dir, rules);
        let Ok(entries) = fs::read_dir(dir) else {
            rules.truncate(saved_len);
            return true;
        };
        let mut items: Vec<_> = entries.flatten().collect();
        items.sort_by_key(|e| e.file_name().to_string_lossy().to_lowercase());
        for entry in items {
            if cancelled() {
                rules.truncate(saved_len);
                return false;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            // Never follow symlinks or junctions so a search cannot leave the project or loop.
            if meta.file_type().is_symlink() {
                continue;
            }
            let is_dir = meta.is_dir();
            if is_dir && ALWAYS_SKIP.iter().any(|s| s.eq_ignore_ascii_case(&name)) {
                continue;
            }
            let rel = if rel_dir.is_empty() {
                name
            } else {
                format!("{rel_dir}/{name}")
            };
            if is_ignored(rules, &rel, is_dir) {
                continue;
            }
            if is_dir {
                if !step(
                    root,
                    &path,
                    &rel,
                    depth + 1,
                    rules,
                    seen,
                    cut,
                    cancelled,
                    visit,
                ) {
                    rules.truncate(saved_len);
                    return false;
                }
            } else if meta.is_file() {
                // Keep exact parity with files::resolve for reserved/git names.
                if resolve(root, &rel).is_err() {
                    continue;
                }
                *seen += 1;
                if *seen > MAX_WALK_FILES {
                    *cut = true;
                    rules.truncate(saved_len);
                    return false;
                }
                if !visit(rel, path) {
                    *cut = true;
                    rules.truncate(saved_len);
                    return false;
                }
            }
        }
        rules.truncate(saved_len);
        true
    }

    step(
        root, root, "", 0, &mut rules, &mut seen, &mut cut, cancelled, visit,
    );
    cut
}

/// Lower score is better. None means no match.
fn score_path(path: &str, query: &str) -> Option<(u8, usize, usize)> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Some((0, 0, path.len()));
    }
    let lower = path.to_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(&lower);
    if name == q {
        return Some((0, 0, lower.len()));
    }
    if name.starts_with(&q) {
        return Some((1, 0, lower.len()));
    }
    if let Some(pos) = name.find(&q) {
        return Some((2, pos, lower.len()));
    }
    if let Some(pos) = lower.find(&q) {
        return Some((3, pos, lower.len()));
    }
    // Fuzzy subsequence across the path.
    let mut qi = q.chars().peekable();
    let mut gaps = 0usize;
    let mut started = false;
    for c in lower.chars() {
        if qi.peek() == Some(&c) {
            qi.next();
            started = true;
        } else if started {
            gaps += 1;
        }
    }
    if qi.peek().is_none() {
        Some((4, gaps, lower.len()))
    } else {
        None
    }
}

pub fn find_in(root: &Path, query: &str, cancelled: &dyn Fn() -> bool) -> Vec<String> {
    let mut scored: Vec<((u8, usize, usize), String)> = Vec::new();
    let q = query.trim();
    walk_files(root, cancelled, &mut |rel, _| {
        if let Some(score) = score_path(&rel, q) {
            scored.push((score, rel));
            if q.is_empty() && scored.len() >= MAX_FIND_RESULTS {
                return false;
            }
        }
        true
    });
    if cancelled() {
        return Vec::new();
    }
    scored.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    scored
        .into_iter()
        .take(MAX_FIND_RESULTS)
        .map(|(_, path)| path)
        .collect()
}

pub fn search_in(root: &Path, query: &str, cancelled: &dyn Fn() -> bool) -> SearchResult {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return SearchResult {
            lines: Vec::new(),
            cut: false,
        };
    }
    let mut lines = Vec::new();
    let mut hit_cap = false;
    let walk_cut = walk_files(root, cancelled, &mut |rel, path| {
        let Ok(meta) = fs::metadata(&path) else {
            return true;
        };
        if meta.len() == 0 || meta.len() > MAX_SEARCH_FILE {
            return true;
        }
        let Ok(file) = fs::File::open(&path) else {
            return true;
        };
        let mut bytes = Vec::with_capacity(meta.len().min(MAX_SEARCH_FILE) as usize);
        if file
            .take(MAX_SEARCH_FILE + 1)
            .read_to_end(&mut bytes)
            .is_err()
        {
            return true;
        }
        if bytes.len() as u64 > MAX_SEARCH_FILE {
            return true;
        }
        let sample = &bytes[..bytes.len().min(8 * 1024)];
        if sample.contains(&0) {
            return true;
        }
        let Ok(text) = String::from_utf8(bytes) else {
            return true;
        };
        for (idx, raw_line) in text.lines().enumerate() {
            if cancelled() {
                return false;
            }
            if raw_line.to_lowercase().contains(&needle) {
                let clipped: String = raw_line.trim().chars().take(MAX_LINE_CHARS).collect();
                lines.push(FoundLine {
                    path: rel.clone(),
                    line: (idx + 1) as u32,
                    text: clipped,
                });
                if lines.len() >= MAX_SEARCH_RESULTS {
                    hit_cap = true;
                    return false;
                }
            }
        }
        true
    });
    if cancelled() {
        return SearchResult {
            lines: Vec::new(),
            cut: false,
        };
    }
    SearchResult {
        lines,
        cut: hit_cap || walk_cut,
    }
}

/// Uses the conversation's working folder when trusted and present, otherwise the project folder.
fn search_root(store: &Store, workspace_id: &str, thread_id: Option<&str>) -> Result<PathBuf> {
    if let Some(tid) = thread_id.filter(|s| !s.is_empty()) {
        if let Ok(work) = commits::work_of(store, tid) {
            if work.workspace_id == workspace_id {
                if let Ok(real) = fs::canonicalize(&work.folder) {
                    return Ok(real);
                }
            }
        }
    }
    project_root(store, workspace_id)
}

#[tauri::command(async)]
pub fn files_find(
    store: State<'_, Store>,
    workspace_id: String,
    thread_id: Option<String>,
    query: String,
) -> Result<Vec<String>> {
    let gen = FIND_GEN.fetch_add(1, Ordering::Relaxed) + 1;
    let root = search_root(&store, &workspace_id, thread_id.as_deref())?;
    Ok(find_in(&root, &query, &|| {
        FIND_GEN.load(Ordering::Relaxed) != gen
    }))
}

#[tauri::command(async)]
pub fn files_search(
    store: State<'_, Store>,
    workspace_id: String,
    thread_id: Option<String>,
    query: String,
) -> Result<SearchResult> {
    let gen = SEARCH_GEN.fetch_add(1, Ordering::Relaxed) + 1;
    let root = search_root(&store, &workspace_id, thread_id.as_deref())?;
    Ok(search_in(&root, &query, &|| {
        SEARCH_GEN.load(Ordering::Relaxed) != gen
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_repo() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path().join("app");
        fs::create_dir_all(app.join("src/utils")).unwrap();
        fs::create_dir_all(app.join("logs")).unwrap();
        fs::create_dir_all(app.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(app.join(".git")).unwrap();
        fs::write(
            app.join(".gitignore"),
            "*.log\nlogs/\n!keep.log\nsecret.txt\n",
        )
        .unwrap();
        fs::write(
            app.join("src/tides.ts"),
            "export function harbour() {\n  return 'ok';\n}\n",
        )
        .unwrap();
        fs::write(
            app.join("src/utils/format.ts"),
            "export const harbourName = 'Pier';\n",
        )
        .unwrap();
        fs::write(app.join("debug.log"), "harbour ignored\n").unwrap();
        fs::write(app.join("keep.log"), "harbour kept\n").unwrap();
        fs::write(app.join("logs/out.txt"), "harbour in logs dir\n").unwrap();
        fs::write(app.join("secret.txt"), "harbour secret\n").unwrap();
        fs::write(app.join("node_modules/pkg/index.js"), "harbour dep\n").unwrap();
        fs::write(app.join(".git/config"), "harbour git\n").unwrap();
        fs::write(app.join("bin.dat"), b"harbour\0binary").unwrap();
        let root = fs::canonicalize(&app).unwrap();
        (dir, root)
    }

    #[test]
    fn finds_files_respecting_gitignore_and_ranking_matches() {
        let (_dir, root) = sample_repo();
        let all = find_in(&root, "", &|| false);
        assert!(all.contains(&"src/tides.ts".to_string()));
        assert!(all.contains(&"keep.log".to_string()));
        assert!(!all.iter().any(|p| p.contains("debug.log")));
        assert!(!all.iter().any(|p| p.contains("logs/")));
        assert!(!all.iter().any(|p| p.contains("secret.txt")));
        assert!(!all.iter().any(|p| p.contains("node_modules")));
        assert!(!all.iter().any(|p| p.contains(".git/")));

        let ranked = find_in(&root, "tides", &|| false);
        assert_eq!(ranked.first().map(String::as_str), Some("src/tides.ts"));

        let fuzzy = find_in(&root, "suf", &|| false);
        assert!(fuzzy.contains(&"src/utils/format.ts".to_string()));
    }

    #[test]
    fn searches_contents_bounded_and_skips_binary_and_ignored() {
        let (_dir, root) = sample_repo();
        let res = search_in(&root, "HARBOUR", &|| false);
        let paths: Vec<_> = res.lines.iter().map(|l| l.path.as_str()).collect();
        assert!(paths.contains(&"src/tides.ts"));
        assert!(paths.contains(&"src/utils/format.ts"));
        assert!(paths.contains(&"keep.log"));
        assert!(!paths.contains(&"debug.log"));
        assert!(!paths.contains(&"secret.txt"));
        assert!(!paths.contains(&"bin.dat"));
        assert!(!paths
            .iter()
            .any(|p| p.contains("node_modules") || p.contains(".git")));
        assert!(!res.cut);
    }

    #[test]
    fn cancels_immediately_when_flag_trips() {
        let (_dir, root) = sample_repo();
        assert!(find_in(&root, "tides", &|| true).is_empty());
        assert!(search_in(&root, "harbour", &|| true).lines.is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn never_follows_junctions_outside_the_project() {
        let (dir, root) = sample_repo();
        fs::write(dir.path().join("outside.txt"), "harbour outside").unwrap();
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(dir.path().join("app").join("escape"))
            .arg(dir.path())
            .output()
            .unwrap();
        assert!(made.status.success());
        let found = find_in(&root, "outside", &|| false);
        assert!(found.is_empty(), "escaped via junction: {found:?}");
        let searched = search_in(&root, "outside", &|| false);
        assert!(searched.lines.is_empty());
    }
}
