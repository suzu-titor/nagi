//! Compiled filter engine. Decisions stay in this process and take well under a
//! millisecond once the lists are loaded.
use adblock::{
    lists::{FilterSet, ParseOptions},
    request::Request,
    resources::Resource,
    Engine,
};
use serde::{Deserialize, Serialize};

const BUILTIN: &str = include_str!("builtin.txt");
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
}

impl Compiled {
    pub fn from_lists(lists: &[String]) -> Self {
        let mut set = FilterSet::new(false);
        set.add_filter_list(BUILTIN.to_owned(), ParseOptions::default());
        for list in lists {
            if looks_like_list(list) {
                set.add_filter_list(list.clone(), ParseOptions::default());
            }
        }
        let mut engine = Engine::new_with_filter_set(set);
        engine.use_resources(builtin_resources());
        Self { engine }
    }

    pub fn builtin() -> Self {
        Self::from_lists(&[])
    }

    pub fn serialize(&self) -> Vec<u8> {
        self.engine.serialize()
    }

    pub fn deserialize(bytes: &[u8]) -> Option<Self> {
        let mut engine = Engine::default();
        engine.deserialize(bytes).ok()?;
        engine.use_resources(builtin_resources());
        Some(Self { engine })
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

    /// Script that runs before the page's own scripts. It talks to nobody.
    pub fn page_script(&self, url: &str) -> String {
        let cosmetic = self.cosmetic(url);
        let selectors: Vec<&str> = cosmetic.hide_selectors.iter().map(String::as_str).collect();
        let css = if selectors.is_empty() {
            String::new()
        } else {
            format!(
                "{}{{display:none!important;visibility:hidden!important;height:0!important;min-height:0!important;}}",
                selectors.join(",")
            )
        };
        let css_json = serde_json::to_string(&css).unwrap_or_else(|_| "\"\"".into());
        let selectors_json =
            serde_json::to_string(&cosmetic.hide_selectors).unwrap_or_else(|_| "[]".into());
        let style_id = uuid::Uuid::new_v4().simple().to_string();
        let scriptlets = safe_scriptlets(&cosmetic.injected_script);
        format!(
            r#"(function(){{
  var css = {css_json};
  var hide = {selectors_json};
  var sid = "{style_id}";
  var apply = function(){{
    if (!css) return;
    var root = document.documentElement;
    if (!root) return;
    var s = document.getElementById(sid);
    if (!s) {{
      s = document.createElement("style");
      s.id = sid;
      (document.head || root).appendChild(s);
    }}
    s.textContent = css;
  }};
  apply();
  document.addEventListener("DOMContentLoaded", apply);
  try {{ {scriptlets} }} catch (e) {{}}
  var collapse = function(){{
    if (!hide.length) return;
    var frames = document.querySelectorAll("iframe");
    for (var i = 0; i < frames.length; i++) {{
      var f = frames[i];
      var matched = false;
      for (var j = 0; j < hide.length; j++) {{
        try {{ if (f.matches(hide[j])) {{ matched = true; break; }} }} catch (e) {{}}
      }}
      if (matched) {{
        f.style.setProperty("display", "none", "important");
        f.style.setProperty("height", "0", "important");
      }}
    }}
  }};
  document.addEventListener("DOMContentLoaded", collapse);
  setTimeout(collapse, 800);
}})();"#
        )
    }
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

fn builtin_resources() -> Vec<Resource> {
    serde_json::from_str(RESOURCES).unwrap_or_default()
}

fn safe_scriptlets(script: &str) -> String {
    let lower = script.to_ascii_lowercase();
    if script.is_empty()
        || lower.contains("nagi")
        || script.contains("postMessage")
        || script.contains("chrome.webview")
        || script.contains("</")
    {
        String::new()
    } else {
        script.to_owned()
    }
}

/// Sign-in and payment hosts stay reachable even if a list would block them.
pub fn stays_open(url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(url) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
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

pub fn request_type_from_context(kind: u32) -> &'static str {
    // COREWEBVIEW2_WEB_RESOURCE_CONTEXT values.
    match kind {
        1 => "document",
        2 => "stylesheet",
        3 => "image",
        4 => "media",
        5 => "font",
        6 => "script",
        7 => "xmlhttprequest",
        8 => "xmlhttprequest",
        9 => "websocket",
        10 => "other",
        11 => "ping",
        14 => "csp",
        _ => "other",
    }
}
