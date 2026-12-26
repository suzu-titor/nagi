//! Pages that a research looks up by itself. Each opens in a view of its own that has none of
//! the person's sign-ins, cookies or history, answers once, and is closed again. Addresses on
//! this computer or its network are refused, so a page on the web cannot send a research there.
use super::read::{file_name, read_view, validate_capture, with_dom, PageCapture, ReadScope};
use super::*;
use crate::{notes::NoteSource, store::new_id};
use std::{collections::HashSet, sync::atomic::AtomicUsize};

const AT_ONCE: usize = 4;
const LOAD_WAIT: Duration = Duration::from_secs(15);
const SEARCH_WAIT: Duration = Duration::from_secs(8);
/// This many are enough to stop waiting for more.
const PLENTY: usize = 5;
const MOST_RESULTS: usize = 12;

static OPEN: AtomicUsize = AtomicUsize::new(0);
struct Place;
impl Place {
    fn take() -> Result<Self> {
        if OPEN.fetch_add(1, Ordering::AcqRel) >= AT_ONCE {
            OPEN.fetch_sub(1, Ordering::AcqRel);
            return Err(AppError::Unavailable(
                "Too many pages are being read already.".into(),
            ));
        }
        Ok(Self)
    }
}
impl Drop for Place {
    fn drop(&mut self) {
        OPEN.fetch_sub(1, Ordering::AcqRel);
    }
}

/// Whether an address is on this computer or its own network rather than on the web.
pub(super) fn is_near(url: &Url) -> bool {
    match url.host() {
        Some(url::Host::Ipv4(ip)) => {
            let [a, b, ..] = ip.octets();
            ip.is_loopback()
                || ip.is_private()
                || ip.is_link_local()
                || ip.is_unspecified()
                || ip.is_broadcast()
                || ip.is_multicast()
                || (a == 100 && (64..128).contains(&b))
        }
        Some(url::Host::Ipv6(ip)) => {
            ip.is_loopback()
                || ip.is_unspecified()
                || ip.is_multicast()
                || ip.to_ipv4_mapped().is_some()
                || (ip.segments()[0] & 0xfe00) == 0xfc00
                || (ip.segments()[0] & 0xffc0) == 0xfe80
        }
        Some(url::Host::Domain(name)) => {
            let name = name.trim_end_matches('.').to_ascii_lowercase();
            !name.contains('.')
                || [
                    ".localhost",
                    ".local",
                    ".internal",
                    ".lan",
                    ".home",
                    ".home.arpa",
                    ".corp",
                    ".intranet",
                ]
                .iter()
                .any(|end| name.ends_with(end))
        }
        None => true,
    }
}

/// An address a research may open. Near ones only with a search engine that is near itself.
fn allowed(raw: &str, near: bool) -> Result<Url> {
    let url = web_url(raw)?;
    if !near && is_near(&url) {
        return Err(AppError::Forbidden(
            "A research only opens pages on the web.".into(),
        ));
    }
    Ok(url)
}

struct Visit(AppHandle, Webview, String);
impl Drop for Visit {
    fn drop(&mut self) {
        let _ = self.1.hide();
        let _ = self.1.close();
        crate::shield::forget_in(&self.0, &self.2);
    }
}

/// Opens an address and waits until it is there. The view goes when the result is dropped.
fn visit(app: &AppHandle, url: Url, near: bool) -> Result<Visit> {
    let id = format!("lookup-{}", new_id());
    let mut builder =
        WebviewBuilder::new(&id, WebviewUrl::External("about:blank".parse().unwrap()))
            .data_directory(app.state::<Store>().1.join("pages"))
            // These are the same for every page, or the engine refuses to open one next to another.
            .browser_extensions_enabled(true)
            .scroll_bar_style(ScrollBarStyle::FluentOverlay)
            .incognito(true)
            .focused(false)
            .on_navigation(move |u| {
                u.as_str() == "about:blank" || allowed(u.as_str(), near).is_ok()
            })
            .on_new_window(|_, _| NewWindowResponse::Deny);
    if let Some(args) = hardware_acceleration_args(app) {
        builder = builder.additional_browser_args(&args);
    }
    // Past the edge of the window, where it lays out and draws as if it were seen.
    let w = app.get_window(MAIN_WINDOW).ok_or_else(missing)?.add_child(
        builder,
        LogicalPosition::new(-4000., 0.),
        LogicalSize::new(1280., 1600.),
    )?;
    let visit = Visit(app.clone(), w.clone(), id.clone());
    let (tx, rx) = mpsc::channel();
    native::install_lookup(&w, app, id, tx)?;
    w.navigate(url)?;
    let end = Instant::now() + LOAD_WAIT;
    loop {
        let left = end.saturating_duration_since(Instant::now());
        match rx.recv_timeout(left) {
            Ok(native::Arrived::Yes) => return Ok(visit),
            // It went on to another address, which comes next.
            Ok(native::Arrived::Elsewhere) => {}
            Ok(native::Arrived::No) => return Err(AppError::Unreadable),
            // Slow pictures or adverts. The text may be there already.
            Err(_) => return Ok(visit),
        }
    }
}

const LINKS_JS: &str = r#"(() => {
  const out = [];
  for (const a of document.querySelectorAll('a[href]')) {
    const head = a.querySelector('h1,h2,h3') || a.closest('h1,h2,h3');
    const text = String((head || a).textContent || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (text) out.push([String(a.href).slice(0, 4000), text, !!head]);
    if (out.length >= 600) break;
  }
  return { links: out, title: String(document.title || '') };
})()"#;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Found {
    pub url: String,
    pub title: String,
}

/// The address behind a search engine's own link, which counts the click first.
fn behind(url: &Url) -> Option<Url> {
    let host = url.host_str()?;
    let value = |key: &str| {
        url.query_pairs()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.into_owned())
    };
    let raw = if host.ends_with("duckduckgo.com") && url.path().starts_with("/l/") {
        value("uddg")
    } else if host.contains("google.") && url.path() == "/url" {
        value("q").or_else(|| value("url"))
    } else if host.ends_with("bing.com") && url.path().starts_with("/ck/") {
        value("u").and_then(|u| {
            let data = u.strip_prefix("a1")?.trim_end_matches('=');
            let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
                .decode(data)
                .ok()?;
            String::from_utf8(bytes).ok()
        })
    } else {
        None
    }?;
    web_url(&raw).ok()
}

/// The last two parts of a name, which is close enough to tell one site from another.
fn site(url: &Url) -> String {
    let host = url.host_str().unwrap_or_default().trim_end_matches('.');
    let mut parts: Vec<&str> = host.rsplit('.').take(2).collect();
    parts.reverse();
    parts.join(".")
}

/// The results among the links of a search engine's page, in their order.
pub(super) fn results(links: &[(String, String, bool)], engine: &Url, near: bool) -> Vec<Found> {
    let own = |url: &Url| match near {
        // On this computer, one address can be the engine and the pages it finds.
        true => url.path() == engine.path() && url.port() == engine.port(),
        false => site(url) == site(engine),
    };
    let mut seen = HashSet::new();
    let all: Vec<(Found, bool)> = links
        .iter()
        .filter_map(|(href, title, headed)| {
            let url = web_url(href).ok()?;
            let mut url = behind(&url).unwrap_or(url);
            if own(&url) || (!near && is_near(&url)) {
                return None;
            }
            url.set_fragment(None);
            let words = title.split_whitespace().count();
            if !headed && (words < 3 || title.chars().count() < 14) {
                return None;
            }
            let title = title.clone();
            seen.insert(url.to_string()).then(|| {
                let url = url.into();
                (Found { url, title }, *headed)
            })
        })
        .collect();
    // Engines put the titles of their results in headings. Other links are the page's own.
    let headed = all.iter().filter(|(_, headed)| *headed).count() >= 3;
    all.into_iter()
        .filter(|(_, own)| !headed || *own)
        .map(|(found, _)| found)
        .take(MOST_RESULTS)
        .collect()
}

/// Asks a search engine, whose address already has the words in it, and lists what it found.
#[tauri::command(async)]
pub fn lookup_search(app: AppHandle, address: String) -> Result<Vec<Found>> {
    let engine = web_url(&address)?;
    let near = is_near(&engine);
    let _place = Place::take()?;
    let visit = visit(&app, engine.clone(), near)?;
    let end = Instant::now() + SEARCH_WAIT;
    let mut found = Vec::new();
    loop {
        let reply = native::eval_isolated(
            &visit.1,
            LINKS_JS,
            Duration::from_secs(4),
            2_500,
            2 * 1024 * 1024,
        );
        if let Ok(reply) = reply {
            let links: Vec<(String, String, bool)> =
                serde_json::from_value(reply["links"].clone()).unwrap_or_default();
            let now = results(&links, &engine, near);
            let settled = !now.is_empty() && now.len() == found.len();
            found = now;
            if found.len() >= PLENTY || settled {
                return Ok(found);
            }
        }
        if Instant::now() >= end {
            return Ok(found);
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

/// Reads one page that a search found, or that the person named. `engine` is the search that is
/// used: only one on this computer lets a research read pages there.
#[tauri::command(async)]
pub fn lookup_read(app: AppHandle, address: String, engine: String) -> Result<PageCapture> {
    let near = web_url(&engine).is_ok_and(|e| is_near(&e));
    let url = allowed(&address, near)?;
    let preferences = crate::workspace::preferences(&app.state::<Store>())?;
    if !read::reading_allowed(&preferences, url.as_str()) {
        return Err(AppError::NotAllowed);
    }
    let _place = Place::take()?;
    let visit = visit(&app, url, near)?;
    let w = &visit.1;
    let (pdf, reply) = read_view(w, ReadScope::Page)?;
    // Where it ended up is what was read, so that decides once more.
    let at = allowed(w.url()?.as_str(), near)?;
    if !read::reading_allowed(&preferences, at.as_str()) {
        return Err(AppError::NotAllowed);
    }
    let title = native::eval_isolated(
        w,
        &with_dom("String(document.title || '')"),
        Duration::from_secs(3),
        1_000,
        16 * 1024,
    );
    let url = crate::notes::clean_source_url(at.as_str()).map_err(|_| AppError::Unreadable)?;
    let title = title
        .ok()
        .and_then(|t| t.as_str().map(str::to_owned))
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| match pdf {
            true => file_name(&url),
            false => url.clone(),
        });
    let source = NoteSource {
        url,
        title,
        captured_at: now_ms(),
    };
    validate_capture(reply, "", ReadScope::Page, source)?.ok_or(AppError::Unreadable)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(raw: &str) -> Url {
        Url::parse(raw).unwrap()
    }

    #[test]
    fn only_the_web_is_far_enough_away() {
        for near in [
            "http://localhost:3000/",
            "http://router/",
            "http://127.0.0.1/",
            "http://10.0.0.8/",
            "http://192.168.1.1/",
            "http://172.20.0.1/",
            "http://169.254.169.254/latest",
            "http://100.101.1.1/",
            "http://[::1]/",
            "http://[fd00::1]/",
            "http://[fe80::1]/",
            "http://[::ffff:10.0.0.1]/",
            "http://nas.local/",
            "http://wiki.corp/",
            "http://0x7f.1/",
        ] {
            assert!(is_near(&url(near)), "{near}");
            assert!(allowed(near, false).is_err(), "{near}");
        }
        for far in [
            "https://example.org/",
            "http://8.8.8.8/",
            "https://localhost.example.org/",
        ] {
            assert!(!is_near(&url(far)), "{far}");
            assert!(allowed(far, false).is_ok(), "{far}");
        }
        assert!(allowed("file:///C:/secret.txt", true).is_err());
    }

    fn links(all: &[(&str, &str, bool)]) -> Vec<(String, String, bool)> {
        all.iter()
            .map(|(u, t, h)| (u.to_string(), t.to_string(), *h))
            .collect()
    }

    #[test]
    fn results_are_the_headed_links_to_other_sites() {
        let engine = url("https://www.bing.com/search?q=tides");
        let there = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode("https://tides.example/why#top");
        let counted = format!("https://www.bing.com/ck/a?!&p=1&u=a1{there}&ntb=1");
        let found = results(
            &links(&[
                ("https://www.bing.com/images", "Pictures of the tides", true),
                (&counted, "Why there are tides", true),
                (
                    "https://tides.example/why",
                    "Why there are tides, again",
                    true,
                ),
                ("https://moon.example/", "The moon", true),
                (
                    "https://ads.example/",
                    "Something else that is not a result",
                    false,
                ),
                ("http://192.168.0.1/", "The router", true),
                ("https://sea.example/", "The sea", true),
            ]),
            &engine,
            false,
        );
        let urls: Vec<_> = found.iter().map(|f| &*f.url).collect();
        assert_eq!(
            urls,
            [
                "https://tides.example/why",
                "https://moon.example/",
                "https://sea.example/"
            ]
        );
    }

    #[test]
    fn an_engine_without_headings_still_gives_its_longer_links() {
        let engine = url("https://html.duckduckgo.com/html/?q=tides");
        let found = results(
            &links(&[
                (
                    "https://duckduckgo.com/l/?uddg=https%3A%2F%2Ftides.example%2F&rut=1",
                    "Why there are tides",
                    false,
                ),
                ("https://about.example/", "About us", false),
            ]),
            &engine,
            false,
        );
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].url, "https://tides.example/");
    }
}
