//! Cleans addresses saved with a note. Pages never choose the stored URL.
use crate::error::{AppError, Result};
use url::Url;

const MAX_SOURCE_URL: usize = 8_192;

/// Matched anywhere in a name after case, `-` and `_` are removed, so that
/// `authToken`, `X-Amz-Security-Token` and `refresh_token` are all caught.
const SECRET_PARTS: &[&str] = &[
    "token",
    "secret",
    "passw",
    "signature",
    "apikey",
    "accesskey",
    "session",
    "credential",
    "jwt",
    "oauth",
    "csrf",
    "xsrf",
];
/// Short names that are only secret when they are the whole name.
const SECRET_NAMES: &[&str] = &[
    "key",
    "code",
    "sig",
    "auth",
    "authorization",
    "pwd",
    "sid",
    "ticket",
    "otp",
    "nonce",
];

const TRACKING_PARAMS: &[&str] = &["gclid", "fbclid", "msclkid", "dclid", "mc_eid", "igshid"];

fn char_len(text: &str) -> usize {
    text.chars().count()
}

fn is_stripped_param(name: &str) -> bool {
    let key = name.trim().to_ascii_lowercase();
    let plain = key.replace(['-', '_', '.'], "");
    key.starts_with("utm_")
        || plain.starts_with("xamz")
        || plain.starts_with("xgoog")
        || TRACKING_PARAMS.contains(&key.as_str())
        || SECRET_NAMES.contains(&plain.as_str())
        || SECRET_PARTS.iter().any(|part| plain.contains(part))
}

/// Keeps an http(s) address, without credentials, fragments or secret and
/// tracking query parameters. Ordinary parameters stay in their original order.
pub fn clean_source_url(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || char_len(trimmed) > MAX_SOURCE_URL {
        return Err(AppError::Invalid(
            "That address cannot be saved with a note.".into(),
        ));
    }
    let mut url = Url::parse(trimmed)
        .map_err(|_| AppError::Invalid("That address cannot be saved with a note.".into()))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(AppError::Invalid(
            "Only web addresses can be saved with a note.".into(),
        ));
    }
    if url.host_str().is_none() {
        return Err(AppError::Invalid(
            "That address cannot be saved with a note.".into(),
        ));
    }
    let _ = url.set_username("");
    let _ = url.set_password(None);
    url.set_fragment(None);

    let kept: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(name, _)| !is_stripped_param(name))
        .map(|(name, value)| (name.into_owned(), value.into_owned()))
        .collect();
    if kept.is_empty() {
        url.set_query(None);
    } else {
        url.query_pairs_mut().clear();
        for (name, value) in kept {
            url.query_pairs_mut().append_pair(&name, &value);
        }
    }
    Ok(url.into())
}

/// Files and notes that were kept as a research source have no web address.
const KEPT_SOURCE: &str = "nagi:source/";

/// As `clean_source_url`, and also lets a kept source of Nagi's own be cited.
pub fn clean_kept_url(raw: &str) -> Result<String> {
    match raw.trim().strip_prefix(KEPT_SOURCE) {
        Some(id) => uuid::Uuid::parse_str(id)
            .map(|id| format!("{KEPT_SOURCE}{id}"))
            .map_err(|_| AppError::Invalid("That source cannot be saved with a note.".into())),
        None => clean_source_url(raw),
    }
}
