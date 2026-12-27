//! Compiled filter engine. Decisions stay in this process and take well under a
//! millisecond once the lists are loaded.
use super::helpers;
use adblock::{
    lists::{FilterSet, ParseOptions},
    request::Request,
    resources::{PermissionMask, Resource},
    Engine,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

const BUILTIN: &str = include_str!("builtin.txt");
const PAGE: &str = include_str!("page.js");
const RESOURCES: &str = include_str!("resources.json");

/// What to do with one request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    Allow,
    Block,
    Redirect { body: Vec<u8>, mime: String },
    Rewrite { url: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListInfo {
    pub id: String,
    pub title: String,
    pub source: String,
    pub licence: String,
    pub fetched_at: Option<i64>,
    pub bytes: usize,
    pub shipped: bool,
}

pub struct Compiled {
    engine: Engine,
    /// What hides a box by its class or id on any site, such as `.ad-banner`.
    generic: Vec<String>,
}

/// The rules of one list, and what they may do.
pub struct List {
    pub text: String,
    /// uBlock's own lists may use the strongest helper scripts. Nobody else's may.
    pub trusted: bool,
}

impl From<String> for List {
    fn from(text: String) -> Self {
        Self {
            text,
            trusted: false,
        }
    }
}

impl Compiled {
    pub fn from_lists(lists: &[List], helpers: Vec<Resource>) -> Self {
        let mut set = FilterSet::new(false);
        set.add_filter_list(BUILTIN.to_owned(), ParseOptions::default());
        let mut names = Names::default();
        names.learn(BUILTIN);
        for list in lists {
            if looks_like_list(&list.text) {
                let text = for_this_browser(&list.text);
                names.learn(&text);
                let permissions = if list.trusted {
                    helpers::TRUSTED
                } else {
                    PermissionMask::default()
                };
                set.add_filter_list(
                    text,
                    ParseOptions {
                        permissions,
                        ..ParseOptions::default()
                    },
                );
            }
        }
        let mut engine = Engine::new_with_filter_set(set);
        engine.use_resources(resources(helpers));
        let mut generic =
            engine.hidden_class_id_selectors(&names.classes, &names.ids, &HashSet::new());
        generic.retain(|selector| !names.kept.contains(selector));
        generic.sort_unstable();
        generic.dedup();
        Self { engine, generic }
    }

    pub fn builtin() -> Self {
        Self::from_lists(&[], Vec::new())
    }

    /// The general hiding rules, a line each, and then the engine.
    pub fn serialize(&self) -> Vec<u8> {
        let generic = self.generic.join("\n");
        let mut bytes = (generic.len() as u64).to_le_bytes().to_vec();
        bytes.extend_from_slice(generic.as_bytes());
        bytes.extend(self.engine.serialize());
        bytes
    }

    pub fn deserialize(bytes: &[u8], helpers: Vec<Resource>) -> Option<Self> {
        let (length, rest) = bytes.split_first_chunk::<8>()?;
        let length = usize::try_from(u64::from_le_bytes(*length)).ok()?;
        let (generic, rest) = rest.split_at_checked(length)?;
        let generic = std::str::from_utf8(generic).ok()?;
        let mut engine = Engine::default();
        engine.deserialize(rest).ok()?;
        engine.use_resources(resources(helpers));
        Some(Self {
            engine,
            generic: generic.lines().map(str::to_owned).collect(),
        })
    }

    /// `main_document` is the page's own top-level document, which is never blocked.
    pub fn decide(
        &self,
        url: &str,
        source_url: &str,
        request_type: &str,
        method: &str,
        main_document: bool,
    ) -> Decision {
        if main_document {
            return Decision::Allow;
        }
        if stays_open(url) {
            return Decision::Allow;
        }
        let Ok(request) = Request::new(url, source_url, request_type, method) else {
            return Decision::Allow;
        };
        let result = self.engine.check_network_request(&request);
        if let Some(rewritten) = result.rewritten_url.clone() {
            return Decision::Rewrite { url: rewritten };
        }
        if !result.should_block() {
            return Decision::Allow;
        }
        if let Some(redirect) = result.redirect {
            if let Some((mime, body)) = decode_redirect(&redirect) {
                return Decision::Redirect { body, mime };
            }
        }
        Decision::Block
    }

    pub fn cosmetic(&self, url: &str) -> adblock::cosmetic_filter_cache::UrlSpecificResources {
        self.engine.url_cosmetic_resources(url)
    }

    /// The scripts that run before the page's own. They talk to nobody. The helper scripts are
    /// apart, so that one the browser cannot read takes nothing else with it.
    pub fn page_scripts(&self, url: &str) -> Vec<String> {
        self.scripts(url, false)
    }

    /// The same for a frame of another site. The general hiding rules stay out of it.
    pub fn frame_scripts(&self, url: &str) -> Vec<String> {
        self.scripts(url, true)
    }

    fn scripts(&self, url: &str, frame: bool) -> Vec<String> {
        let Some(host) = url::Url::parse(url)
            .ok()
            .and_then(|u| u.host_str().map(str::to_owned))
        else {
            return Vec::new();
        };
        let cosmetic = self.cosmetic(url);
        // A rule each: one that this browser cannot read would silence all the others.
        let mut css = String::new();
        for one in &cosmetic.hide_selectors {
            css.push_str(one);
            css.push_str(HIDE);
        }
        let mut steps = Vec::new();
        for rule in &cosmetic.procedural_actions {
            let Ok(rule) = serde_json::from_str::<Value>(rule) else {
                continue;
            };
            match as_css(&rule) {
                Some(line) => css.push_str(&line),
                None => steps.push(rule),
            }
        }
        if !frame && !cosmetic.generichide {
            self.hide_everywhere(&mut css, &cosmetic.exceptions);
        }
        let mut all = Vec::new();
        if !css.is_empty() || !steps.is_empty() {
            let part = json!({ "host": host, "frame": frame, "css": css, "steps": steps });
            all.push(PAGE.trim_end().replace("__PART__", &part.to_string()));
        }
        if !cosmetic.injected_script.is_empty() {
            let host = json!(host);
            let here = if frame {
                format!("self !== top && location.hostname === {host}")
            } else {
                format!("location.protocol === \"about:\" || location.hostname === {host}")
            };
            all.push(format!(
                "(function () {{\nif (!({here})) return;\nconst scriptletGlobals = {{}};\n{}\n}})();",
                cosmetic.injected_script
            ));
        }
        all
    }

    /// Plain names go in long rules, which the browser reads in a fraction of the time.
    fn hide_everywhere(&self, css: &mut String, kept: &HashSet<String>) {
        let mut plain = Vec::with_capacity(self.generic.len());
        for selector in self.generic.iter().filter(|s| !kept.contains(*s)) {
            let name = &selector[1..];
            let starts = |c: char| c.is_ascii_alphabetic() || c == '_';
            let goes_on = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
            if name.starts_with(starts) && name.chars().all(goes_on) {
                plain.push(selector.as_str());
            } else {
                css.push_str(selector);
                css.push_str(HIDE);
            }
        }
        for some in plain.chunks(500) {
            css.push_str(&some.join(","));
            css.push_str(HIDE);
        }
    }
}

const HIDE: &str = "{display:none!important}\n";

/// A rule with an action that a style sheet can do.
fn as_css(rule: &Value) -> Option<String> {
    let [step] = rule["selector"].as_array()?.as_slice() else {
        return None;
    };
    if step["type"] != "css-selector" {
        return None;
    }
    let selector = step["arg"].as_str()?;
    match rule.get("action") {
        None | Some(Value::Null) => Some(format!("{selector}{HIDE}")),
        Some(action) if action["type"] == "style" => {
            Some(format!("{selector}{{{}}}\n", action["arg"].as_str()?))
        }
        Some(_) => None,
    }
}

/// The classes and ids that general hiding rules begin with, and the rules that a list takes back.
#[derive(Default)]
struct Names {
    classes: HashSet<String>,
    ids: HashSet<String>,
    kept: HashSet<String>,
}

impl Names {
    fn learn(&mut self, list: &str) {
        for line in list.lines() {
            if let Some(kept) = line.strip_prefix("#@#") {
                self.kept.insert(kept.trim().to_owned());
            }
            let Some(rule) = line.strip_prefix("##") else {
                continue;
            };
            let end = |c: char| !(c.is_alphanumeric() || c == '_' || c == '-');
            for (mark, names) in [('.', &mut self.classes), ('#', &mut self.ids)] {
                if let Some(rest) = rule.strip_prefix(mark) {
                    names.insert(rest.split(end).next().unwrap_or(rest).to_owned());
                }
            }
        }
    }
}

/// uBlock's lists have parts for some browsers only, between `!#if` and `!#endif`.
fn for_this_browser(list: &str) -> String {
    if !list.contains("!#if") {
        return list.to_owned();
    }
    let holds = |condition: &str| {
        condition.split("&&").all(|all| {
            all.split("||").any(|one| {
                let one = one.trim().trim_matches(['(', ')']).trim();
                let (not, name) = match one.strip_prefix('!') {
                    Some(name) => (true, name.trim()),
                    None => (false, one),
                };
                let true_here = [
                    "true",
                    "ext_ublock",
                    "env_chromium",
                    "env_edge",
                    "cap_user_stylesheet",
                ]
                .contains(&name);
                true_here != not
            })
        })
    };
    let mut open: Vec<bool> = Vec::new();
    let mut out = String::with_capacity(list.len());
    for line in list.lines() {
        if let Some(condition) = line.strip_prefix("!#if ") {
            open.push(holds(condition));
        } else if line.starts_with("!#else") {
            if let Some(last) = open.last_mut() {
                *last = !*last;
            }
        } else if line.starts_with("!#endif") {
            open.pop();
        } else if open.iter().all(|on| *on) {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

pub fn looks_like_list(text: &str) -> bool {
    let trimmed = text.trim_start();
    if trimmed.is_empty() || trimmed.len() < 8 {
        return false;
    }
    if trimmed.starts_with('<') || trimmed.starts_with('{') {
        return false;
    }
    trimmed.contains('\n')
        || trimmed.contains('^')
        || trimmed.starts_with('!')
        || trimmed.starts_with('|')
}

pub fn builtin_text() -> &'static str {
    BUILTIN
}

/// Nagi's own few come last: they stand in while the fuller set is not there yet.
fn resources(helpers: Vec<Resource>) -> Vec<Resource> {
    let mut all = helpers;
    all.extend(serde_json::from_str::<Vec<Resource>>(RESOURCES).unwrap_or_default());
    all
}

/// Sign-in and payment hosts stay reachable even if a list would block them.
pub fn stays_open(url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(url) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    // Google's ads and their counting come from the same host as its sign-in checks.
    if parsed.path().starts_with("/pagead/") {
        return false;
    }
    const HOSTS: &[&str] = &[
        "accounts.google.com",
        "accounts.youtube.com",
        "www.google.com",
        "gstatic.com",
        "recaptcha.net",
        "login.microsoftonline.com",
        "login.live.com",
        "login.microsoft.com",
        "login.windows.net",
        "account.live.com",
        "account.microsoft.com",
        "msauth.net",
        "msftauth.net",
        "appleid.apple.com",
        "idmsa.apple.com",
        "appleid.cdn-apple.com",
        "gsa.apple.com",
        "paypal.com",
        "www.paypal.com",
        "paypalobjects.com",
        "www.paypalobjects.com",
        "stripe.com",
        "checkout.stripe.com",
        "js.stripe.com",
        "api.stripe.com",
        "stripe.network",
    ];
    HOSTS
        .iter()
        .any(|allowed| host.eq_ignore_ascii_case(allowed) || host.ends_with(&format!(".{allowed}")))
}

fn decode_redirect(redirect: &str) -> Option<(String, Vec<u8>)> {
    let rest = redirect.strip_prefix("data:")?;
    let (meta, data) = rest.split_once(',')?;
    let mime = meta
        .split(';')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or("text/plain")
        .to_owned();
    let body = if meta.contains(";base64") {
        base64::Engine::decode(&base64::engine::general_purpose::STANDARD, data).ok()?
    } else {
        data.as_bytes().to_vec()
    };
    Some((mime, body))
}

/// The numbers are WebView2's COREWEBVIEW2_WEB_RESOURCE_CONTEXT. The page's own document never
/// comes this far, so a document here is one in a frame.
#[cfg_attr(feature = "cef", allow(dead_code))]
pub fn request_type_from_context(kind: u32) -> &'static str {
    match kind {
        1 => "subdocument",
        2 => "stylesheet",
        3 => "image",
        4 => "media",
        5 => "font",
        6 => "script",
        7 | 8 => "xmlhttprequest",
        11 => "websocket",
        14 => "ping",
        15 => "csp_report",
        _ => "other",
    }
}
