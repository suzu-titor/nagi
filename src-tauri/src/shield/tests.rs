use super::{
    engine::{looks_like_list, Compiled, Decision},
    http,
    lists::{self, accept_download},
    load_compiled, rebuild, set_site_off_store, Shield,
};
use crate::store::Store;
use std::{fs, path::PathBuf, time::Instant};

fn engine_with(extra: &str) -> Compiled {
    Compiled::from_lists(&[extra.to_owned()])
}

#[test]
fn opening_the_builtin_engine_is_quick() {
    let dir = tempfile::tempdir().unwrap();
    let start = Instant::now();
    let shield = Shield::open(dir.path());
    let ms = start.elapsed().as_millis();
    assert!(ms < 250, "opening the shield took {ms} ms");
    assert_eq!(
        shield.engine().decide(
            "https://googleads.g.doubleclick.net/pagead/id",
            "https://news.example/",
            "script",
            "GET",
            false,
        ),
        Decision::Block
    );
}

#[test]
fn builtin_blocks_a_known_ad_host_and_allows_the_page() {
    let engine = Compiled::builtin();
    assert_eq!(
        engine.decide(
            "https://googleads.g.doubleclick.net/pagead/id",
            "https://news.example/",
            "script",
            "GET",
            false,
        ),
        Decision::Block
    );
    assert_eq!(
        engine.decide(
            "https://news.example/story",
            "https://news.example/story",
            "document",
            "GET",
            true,
        ),
        Decision::Allow
    );
}

#[test]
fn exceptions_and_important_follow_the_crate() {
    let engine = engine_with(
        "||ads.example^\n@@||ads.example/ok.js\n||tracker.example^\n||tracker.example/keep.js$important\n@@||tracker.example/keep.js\n",
    );
    assert_eq!(
        engine.decide(
            "https://ads.example/banner.js",
            "https://news.example/",
            "script",
            "GET",
            false,
        ),
        Decision::Block
    );
    assert_eq!(
        engine.decide(
            "https://ads.example/ok.js",
            "https://news.example/",
            "script",
            "GET",
            false,
        ),
        Decision::Allow
    );
    assert_eq!(
        engine.decide(
            "https://tracker.example/keep.js",
            "https://news.example/",
            "script",
            "GET",
            false,
        ),
        Decision::Block,
        "important beats a plain exception"
    );
}

#[test]
fn third_party_and_removeparam_and_redirect() {
    let engine = engine_with(
        "||cdn.example^$third-party\n$removeparam=utm_source\n||pixel.example^$redirect=1x1.gif\n",
    );
    assert_eq!(
        engine.decide(
            "https://cdn.example/lib.js",
            "https://news.example/",
            "script",
            "GET",
            false,
        ),
        Decision::Block
    );
    assert_eq!(
        engine.decide(
            "https://cdn.example/lib.js",
            "https://cdn.example/",
            "script",
            "GET",
            false,
        ),
        Decision::Allow,
        "first party is not caught by $third-party"
    );
    match engine.decide(
        "https://news.example/story?utm_source=ad&id=1",
        "https://news.example/",
        "xmlhttprequest",
        "GET",
        false,
    ) {
        Decision::Rewrite { url } => {
            assert!(!url.contains("utm_source"), "{url}");
            assert!(url.contains("id=1"), "{url}");
        }
        other => panic!("expected rewrite, got {other:?}"),
    }
    match engine.decide(
        "https://pixel.example/p.gif",
        "https://news.example/",
        "image",
        "GET",
        false,
    ) {
        Decision::Redirect { mime, body } => {
            assert!(mime.contains("gif"), "{mime}");
            assert!(!body.is_empty());
        }
        other => panic!("expected redirect, got {other:?}"),
    }
}

#[test]
fn sign_in_and_payment_hosts_stay_open() {
    let engine = engine_with("||google.com^\n||paypal.com^\n||stripe.com^\n");
    for url in [
        "https://accounts.google.com/signin",
        "https://login.microsoftonline.com/",
        "https://appleid.apple.com/",
        "https://www.paypal.com/checkout",
        "https://checkout.stripe.com/c/pay",
    ] {
        assert_eq!(
            engine.decide(url, "https://shop.example/", "document", "GET", false),
            Decision::Allow,
            "{url}"
        );
    }
}

#[test]
fn a_decision_is_well_under_a_millisecond() {
    let engine = Compiled::builtin();
    let start = Instant::now();
    for _ in 0..200 {
        let _ = engine.decide(
            "https://googleads.g.doubleclick.net/pagead/id",
            "https://news.example/",
            "script",
            "GET",
            false,
        );
    }
    let each = start.elapsed() / 200;
    assert!(
        each.as_micros() < 1000,
        "one decision took {each:?}, over 1 ms"
    );
}

#[test]
fn damaged_lists_are_ignored() {
    assert!(!looks_like_list(""));
    assert!(!looks_like_list("<html>nope</html>"));
    assert!(!looks_like_list("{ \"error\": true }"));
    assert!(accept_download(b"<html>cut").is_err());
    assert!(accept_download(b"! EasyList\n||ads.exam").is_err());
    assert!(accept_download(&[0xff, 0xfe, 0xfd]).is_err());
    let engine =
        Compiled::from_lists(&["<html>not a list</html>".into(), "||ads.example^\n".into()]);
    assert_eq!(
        engine.decide(
            "https://ads.example/x",
            "https://news.example/",
            "script",
            "GET",
            false,
        ),
        Decision::Block
    );
}

#[test]
fn no_network_still_has_basic_protection() {
    let dir = tempfile::tempdir().unwrap();
    std::env::set_var("NAGI_SHIELD_OFFLINE", "1");
    let fetched = lists::update(dir.path(), true, || true).unwrap();
    std::env::remove_var("NAGI_SHIELD_OFFLINE");
    assert_eq!(fetched, 0);
    let shield = Shield::open(dir.path());
    assert_eq!(
        shield.engine().decide(
            "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js",
            "https://news.example/",
            "script",
            "GET",
            false,
        ),
        Decision::Block
    );
}

#[test]
fn a_cut_off_update_does_not_replace_a_good_list() {
    let dir = tempfile::tempdir().unwrap();
    lists::store_list(dir.path(), "easylist", "! EasyList\n||ads.example^\n").unwrap();
    assert!(accept_download(b"! EasyList\n||ads.exam").is_err());
    let previous = "! EasyList\n".to_owned() + &"||ads.example^\n".repeat(80);
    lists::store_list(dir.path(), "easylist", &previous).unwrap();
    assert!(lists::accept_download_against(b"! EasyList\n||x^\n", Some(&previous)).is_err());
    // A body that is HTML, as a captive portal would give, is refused.
    assert!(lists::accept_download(b"<!doctype html><title>Sign in").is_err());
    let cached = lists::load_cached(dir.path());
    assert_eq!(cached.len(), 1);
    assert!(cached[0].1.contains("||ads.example^"));
}

#[test]
fn per_site_off_is_stored_by_origin() {
    let store = Store::in_memory().unwrap();
    // The table arrives with migration 0013. If it is missing the helper returns empty.
    let _ = store.conn().execute_batch(
        "CREATE TABLE IF NOT EXISTS shield_sites_off (
            origin TEXT PRIMARY KEY,
            updated_at INTEGER NOT NULL
         ) STRICT;",
    );
    set_site_off_store(&store, "https://News.Example/path", true).unwrap();
    let rows = super::list_sites_off(&store).unwrap();
    assert_eq!(rows, vec!["https://news.example".to_string()]);
    set_site_off_store(&store, "https://news.example", false).unwrap();
    assert!(super::list_sites_off(&store).unwrap().is_empty());
}

#[test]
fn serialize_round_trip_keeps_a_rule() {
    let engine = Compiled::from_lists(&["||ads.example^\n".into()]);
    let bytes = engine.serialize();
    let again = Compiled::deserialize(&bytes).expect("cache loads");
    assert_eq!(
        again.decide(
            "https://ads.example/x.js",
            "https://news.example/",
            "script",
            "GET",
            false,
        ),
        Decision::Block
    );
    assert!(Compiled::deserialize(b"not an engine").is_none());
}

#[test]
fn only_official_list_hosts_are_asked() {
    assert!(http::split_url("https://easylist.to/easylist/easylist.txt").is_ok());
    assert!(http::split_url("https://evil.example/list.txt").is_err());
    assert!(http::split_url("http://easylist.to/easylist/easylist.txt").is_err());
}

#[test]
fn cosmetic_script_hides_ad_frames_and_names_nobody() {
    let script = Compiled::builtin().page_script("https://news.example/");
    assert!(script.contains("iframe[src*=\"doubleclick.net\"]") || script.contains("doubleclick"));
    assert!(!script.to_lowercase().contains("nagi"));
    assert!(!script.contains("postMessage"));
    assert!(!script.contains("chrome.webview"));
    assert!(!script.contains("css-hide"));
    assert!(!script.contains("clientHeight < 320"));
}

#[test]
fn turning_the_shield_off_survives_another_privacy_save() {
    let store = Store::in_memory().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let shield = Shield::open(dir.path());
    super::store_switch(&store, false).unwrap();
    store
        .conn()
        .execute(
            "INSERT OR REPLACE INTO settings VALUES('preferences', ?1)",
            [r#"{"privacy":{"history":true,"historyDays":90,"tracking":"balanced","clearOnClose":false}}"#],
        )
        .unwrap();
    super::load_prefs(&store, &shield);
    assert!(
        !shield.on(),
        "saving another privacy field turned the shield back on"
    );
}

#[test]
fn a_main_document_is_never_rewritten() {
    let engine = engine_with("$removeparam=utm_source\n||ads.example^\n");
    assert_eq!(
        engine.decide(
            "https://ads.example/?utm_source=ad",
            "https://ads.example/?utm_source=ad",
            "document",
            "GET",
            true,
        ),
        Decision::Allow
    );
}

#[test]
fn main_document_is_never_blocked_even_on_an_ad_host() {
    let engine = Compiled::builtin();
    assert_eq!(
        engine.decide(
            "https://doubleclick.net/",
            "https://doubleclick.net/",
            "document",
            "GET",
            true,
        ),
        Decision::Allow
    );
}

#[test]
fn every_hiding_rule_stands_alone() {
    let script = engine_with("example.org##.promo\nexample.org##.sponsor\n")
        .page_script("https://example.org/");
    assert!(script.contains(".promo{display:none!important}"));
    assert!(script.contains(".sponsor{display:none!important}"));
}

/// Asks the real addresses, so it is run by hand:
/// `NAGI_SHIELD_DATA=<folder> cargo test --release real_lists -- --ignored --nocapture`
#[test]
#[ignore]
fn real_lists_load_and_answer_in_time() {
    let data = PathBuf::from(std::env::var("NAGI_SHIELD_DATA").expect("NAGI_SHIELD_DATA"));
    println!("fetched {}", lists::update(&data, false, || true).unwrap());
    let at = Instant::now();
    rebuild(&data);
    println!("build {:?}", at.elapsed());
    let at = Instant::now();
    let engine = load_compiled(&data).unwrap();
    println!(
        "load {:?} of {} bytes",
        at.elapsed(),
        fs::metadata(lists::engine_path(&data)).unwrap().len()
    );
    for url in [
        "about:blank",
        "https://example.org/",
        "https://www.theguardian.com/world",
        "https://www.youtube.com/watch?v=abc",
    ] {
        let at = Instant::now();
        let found = engine.cosmetic(url);
        let script = engine.page_script(url);
        println!(
            "{url}: {:?}, {} selectors, script {} bytes, scriptlets {}, generic {}",
            at.elapsed(),
            found.hide_selectors.len(),
            script.len(),
            found.injected_script.len(),
            !found.generichide
        );
    }
    let at = Instant::now();
    for n in 0..1000 {
        engine.decide(
            &format!("https://cdn.example.net/assets/{n}/app.js?v={n}"),
            "https://example.org/",
            "script",
            "GET",
            false,
        );
    }
    println!("1000 decisions {:?}", at.elapsed());
}
