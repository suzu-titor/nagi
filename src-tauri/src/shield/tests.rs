use super::{
    engine::{looks_like_list, request_type_from_context, Compiled, Decision, List},
    http,
    lists::{self, accept_download},
    load_compiled, rebuild, set_site_off_store, Shield,
};
use crate::store::Store;
use adblock::resources::{MimeType, PermissionMask, Resource, ResourceType};
use std::{fs, path::PathBuf, time::Instant};

fn engine_with(extra: &str) -> Compiled {
    Compiled::from_lists(&[extra.to_owned().into()], Vec::new())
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
    let engine = Compiled::from_lists(
        &[
            String::from("<html>not a list</html>").into(),
            String::from("||ads.example^\n").into(),
        ],
        Vec::new(),
    );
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
    lists::store_list(
        dir.path(),
        "easylist",
        "https://easylist.to/x",
        "! EasyList\n||ads.example^\n",
    )
    .unwrap();
    assert!(accept_download(b"! EasyList\n||ads.exam").is_err());
    let previous = "! EasyList\n".to_owned() + &"||ads.example^\n".repeat(80);
    lists::store_list(dir.path(), "easylist", "https://easylist.to/x", &previous).unwrap();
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
    let engine = engine_with("||ads.example^\n##.ad-box\n");
    let bytes = engine.serialize();
    let again = Compiled::deserialize(&bytes, Vec::new()).expect("cache loads");
    assert!(again.page_scripts("https://a.example/")[0].contains(".ad-box"));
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
    assert!(Compiled::deserialize(b"not an engine", Vec::new()).is_none());
}

#[test]
fn lists_for_a_language_come_only_with_that_language() {
    let ids = |tags: &[&str]| -> Vec<&str> {
        let tags: Vec<String> = tags.iter().map(|t| t.to_string()).collect();
        lists::catalog_for(&tags).iter().map(|e| e.id).collect()
    };
    let everybody = ids(&["en-GB"]);
    assert!(everybody.iter().all(|id| !id.starts_with("region-")));
    let two = ids(&["en-GB", "ar-SY", "ar-EG", "de"]);
    assert_eq!(two.len(), everybody.len() + 2);
    assert!(two.contains(&"region-arabic") && two.contains(&"region-germany"));
}

#[test]
fn only_official_list_hosts_are_asked() {
    assert!(http::split_url("https://easylist.to/easylist/easylist.txt").is_ok());
    assert!(http::split_url("https://evil.example/list.txt").is_err());
    assert!(http::split_url("http://easylist.to/easylist/easylist.txt").is_err());
}

#[test]
fn cosmetic_script_hides_ad_frames_and_names_nobody() {
    let script = Compiled::builtin()
        .page_scripts("https://news.example/")
        .concat();
    assert!(script.contains("iframe[src*=\"doubleclick.net\"]") || script.contains("doubleclick"));
    assert!(!script.to_lowercase().contains("nagi"));
    assert!(!script.contains("postMessage"));
    assert!(!script.contains("chrome.webview"));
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
        .page_scripts("https://example.org/")
        .concat();
    assert!(script.contains(".promo{display:none!important}"));
    assert!(script.contains(".sponsor{display:none!important}"));
}

#[test]
fn general_rules_hide_on_every_site_but_the_excepted() {
    let engine = engine_with(
        "##.ad-banner\n###sponsor\n##.shop > .promo\n#@#.kept\n##.kept\n\
         shop.example#@#.ad-banner\n@@||quiet.example^$generichide\n",
    );
    let on = |url: &str| engine.page_scripts(url).concat();
    let news = on("https://news.example/");
    assert!(
        news.contains("#sponsor,.ad-banner{display:none!important}"),
        "{news}"
    );
    assert!(news.contains(".shop > .promo{display:none!important}"));
    assert!(!news.contains(".kept"));
    let shop = on("https://shop.example/");
    assert!(shop.contains("#sponsor") && !shop.contains(".ad-banner"));
    assert!(!on("https://quiet.example/").contains("#sponsor"));
    // Frames of other sites do without them.
    assert!(!engine
        .frame_scripts("https://news.example/")
        .concat()
        .contains(".ad-banner"));
}

#[test]
fn rules_with_steps_reach_the_page() {
    let engine = engine_with(
        "a.example##.row:has-text(Sponsored)\na.example##.gap:style(margin: 0 !important)\n",
    );
    let script = engine.page_scripts("https://a.example/").concat();
    assert!(
        script.contains(r#"{"arg":"Sponsored","type":"has-text"}"#),
        "{script}"
    );
    assert!(script.contains(".gap{margin: 0 !important}"), "{script}");
}

#[test]
fn a_frame_is_stopped_by_the_rules_for_frames() {
    let engine = engine_with("||ads.example^\n||video.example^$subdocument\n");
    let kind = request_type_from_context(1);
    for url in ["https://ads.example/slot", "https://video.example/ad"] {
        let said = engine.decide(url, "https://news.example/", kind, "GET", false);
        assert_eq!(said, Decision::Block, "{url}");
    }
    let script = engine.decide(
        "https://video.example/player.js",
        "https://news.example/",
        request_type_from_context(6),
        "GET",
        false,
    );
    assert_eq!(script, Decision::Allow);
}

#[test]
fn parts_of_a_list_for_other_browsers_are_left_out() {
    let engine = engine_with(
        "!#if env_firefox\n||fox.example^\n!#else\n||chrome.example^\n!#endif\n\
         !#if !cap_html_filtering && !env_mobile\n||both.example^\n!#endif\n",
    );
    let stops = |host: &str| {
        let url = format!("https://{host}/a.js");
        engine.decide(&url, "https://news.example/", "script", "GET", false) == Decision::Block
    };
    assert!(!stops("fox.example"));
    assert!(stops("chrome.example"));
    assert!(stops("both.example"));
}

#[test]
fn only_trusted_lists_use_the_strongest_scripts() {
    let helper = |name: &str, trust: bool| Resource {
        name: name.into(),
        aliases: Vec::new(),
        kind: ResourceType::Mime(MimeType::ApplicationJavascript),
        content: base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            format!(
                "function {}(a) {{ return a; }}",
                name.trim_end_matches(".js")
            ),
        ),
        dependencies: Vec::new(),
        permission: PermissionMask::from_bits(trust.into()),
    };
    let rules = "v.example##+js(plain, x)\nv.example##+js(strong, \"a</b\")\n";
    let scripts = |trusted: bool| {
        let list = List {
            text: rules.into(),
            trusted,
        };
        let helpers = vec![helper("plain.js", false), helper("strong.js", true)];
        Compiled::from_lists(&[list], helpers)
            .page_scripts("https://v.example/")
            .concat()
    };
    assert!(scripts(false).contains("plain(\"x\")") && !scripts(false).contains("strong"));
    assert!(scripts(true).contains("strong("));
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
        let scripts = engine.page_scripts(url);
        for (i, script) in scripts.iter().enumerate() {
            let host = url::Url::parse(url).ok();
            let host = host.as_ref().and_then(|u| u.host_str()).unwrap_or("blank");
            fs::write(data.join(format!("{host}-{i}.js")), script).unwrap();
        }
        let script = scripts.concat();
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
