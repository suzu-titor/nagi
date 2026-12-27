//! Finding words on a page, and how large each site's pages are.
use super::*;
use rusqlite::params;

/// The sizes the keys step through, as other browsers have them.
const STEPS: [f64; 17] = [
    0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 4.0, 5.0,
];
/// Two sizes closer than this are the same one.
const SAME: f64 = 0.005;
/// Longer than anything a person looks for, and short enough to search as they type.
const MAX_FIND: usize = 1_000;

/// A size in whole percent that a page can have.
pub(crate) fn whole(factor: f64) -> f64 {
    if !factor.is_finite() {
        return 1.0;
    }
    (factor.clamp(STEPS[0], STEPS[STEPS.len() - 1]) * 100.0).round() / 100.0
}

/// The next size up or down, also from one between two steps.
pub(super) fn step(from: f64, larger: bool) -> f64 {
    let next = if larger {
        STEPS.iter().find(|s| **s > from + SAME)
    } else {
        STEPS.iter().rev().find(|s| **s < from - SAME)
    };
    next.copied().unwrap_or(whole(from))
}

/// The name a size is kept under. A port is another site, as with programs on this computer.
fn site_of(url: &str) -> Option<String> {
    let url = web_url(url).ok()?;
    let host = url.host_str()?;
    Some(match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_owned(),
    })
}

/// Every size the person chose, in memory so that a page never waits for the disk.
pub(super) struct Zooms {
    usual: f64,
    sites: HashMap<String, f64>,
}

impl Default for Zooms {
    fn default() -> Self {
        Self {
            usual: 1.0,
            sites: HashMap::new(),
        }
    }
}

impl Zooms {
    fn of(&self, url: &str) -> f64 {
        site_of(url)
            .and_then(|site| self.sites.get(&site).copied())
            .unwrap_or(self.usual)
    }

    /// Notes a choice, and says what to write down. The usual size needs no record.
    fn choose(&mut self, url: &str, factor: f64) -> Option<(String, Option<f64>)> {
        let site = site_of(url)?;
        let factor = whole(factor);
        if (factor - self.usual).abs() < SAME {
            self.sites.remove(&site);
            return Some((site, None));
        }
        self.sites.insert(site.clone(), factor);
        Some((site, Some(factor)))
    }
}

pub(super) fn write_zoom(store: &Store, site: &str, factor: Option<f64>) -> Result<()> {
    let conn = store.conn();
    match factor {
        Some(factor) => conn.execute(
            "INSERT OR REPLACE INTO site_zoom VALUES (?1, ?2, ?3)",
            params![site, factor, now_ms()],
        )?,
        None => conn.execute("DELETE FROM site_zoom WHERE site = ?1", [site])?,
    };
    Ok(())
}

fn read_zooms(store: &Store) -> Result<HashMap<String, f64>> {
    let conn = store.conn();
    let mut query = conn.prepare("SELECT site, factor FROM site_zoom")?;
    let rows = query.query_map([], |r| Ok((r.get(0)?, whole(r.get(1)?))))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Forgets what was chosen since then. The names of the sites go with the browsing history.
fn forget_zooms(store: &Store, since: Option<i64>) -> Result<()> {
    store.conn().execute(
        "DELETE FROM site_zoom WHERE changed_at >= ?1",
        [since.unwrap_or(0)],
    )?;
    Ok(())
}

fn load(app: &AppHandle) {
    if let Ok(sites) = read_zooms(&app.state::<Store>()) {
        app.state::<Browser>().zooms().sites = sites;
    }
}

pub(super) fn start_zoom(app: &AppHandle) {
    let usual = app
        .try_state::<crate::prefs::PrefsState>()
        .map_or(1.0, |p| f64::from(p.get().page_zoom) / 100.0);
    app.state::<Browser>().zooms().usual = usual;
    load(app);
}

pub(crate) fn clear_zoom(app: &AppHandle, since: Option<i64>) -> Result<()> {
    forget_zooms(&app.state::<Store>(), since)?;
    load(app);
    zoom_shown(app);
    Ok(())
}

pub(crate) fn set_usual_zoom(app: &AppHandle, percent: u32) {
    app.state::<Browser>().zooms().usual = whole(f64::from(percent) / 100.0);
    zoom_shown(app);
}

/// Pages on screen follow at once. A hidden one does when it is shown.
fn zoom_shown(app: &AppHandle) {
    let shown: Vec<_> = app
        .state::<Browser>()
        .pages()
        .values()
        .filter(|p| p.hidden.is_none())
        .map(|p| p.id.clone())
        .collect();
    for id in shown {
        fit_zoom(app, &id);
    }
}

/// Gives a page the size of its site.
pub(super) fn fit_zoom(app: &AppHandle, id: &str) {
    let Ok(w) = view(app, id) else { return };
    let Some((url, instance)) = app
        .state::<Browser>()
        .pages()
        .get(id)
        .map(|p| (p.url.clone(), p.instance))
    else {
        return;
    };
    let factor = zoom_for(app, &url);
    note_zoom(app, id, instance, factor);
    let _ = native::set_zoom(&w, factor);
}

pub(super) fn zoom_for(app: &AppHandle, url: &str) -> f64 {
    app.state::<Browser>().zooms().of(url)
}

/// Written down before the page is told, so that its own report of it is not news.
pub(super) fn note_zoom(app: &AppHandle, id: &str, instance: u64, factor: f64) {
    let now = app.state::<Browser>().pages().get(id).map(|p| p.zoom);
    if now.is_some_and(|now| (now - factor).abs() >= SAME) {
        update_instance(app, id, instance, |p| p.zoom = factor);
    }
}

fn choose_zoom(app: &AppHandle, url: &str, factor: f64) {
    let b = app.state::<Browser>();
    let chosen = b.zooms().choose(url, factor);
    if let Some((site, factor)) = chosen {
        b.enqueue_write(app, WriteOp::Zoom { site, factor });
    }
}

/// The person turned the wheel with Ctrl held, or used a key that WebView2 answers itself.
/// Returns the size when that is news. Called on the window's thread, so it only takes notes.
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn heard_zoom(app: &AppHandle, id: &str, instance: u64, factor: f64) -> Option<f64> {
    let factor = whole(factor);
    let (url, was) = app
        .state::<Browser>()
        .pages()
        .get(id)
        .filter(|p| p.instance == instance)
        .map(|p| (p.url.clone(), p.zoom))?;
    if (was - factor).abs() < SAME {
        return None;
    }
    note_zoom(app, id, instance, factor);
    choose_zoom(app, &url, factor);
    let app = app.clone();
    // Other pages of the site beside this one follow. Not from here: they answer on this thread.
    std::thread::spawn(move || zoom_shown(&app));
    Some(factor)
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum ZoomStep {
    In,
    Out,
    Reset,
}

#[tauri::command(async)]
pub fn browser_zoom(app: AppHandle, id: String, step: ZoomStep) -> Result<f64> {
    let b = app.state::<Browser>();
    let (url, now) = b
        .pages()
        .get(&id)
        .map(|p| (p.url.clone(), p.zoom))
        .ok_or_else(missing)?;
    let next = match step {
        ZoomStep::In => self::step(now, true),
        ZoomStep::Out => self::step(now, false),
        ZoomStep::Reset => b.zooms().usual,
    };
    choose_zoom(&app, &url, next);
    zoom_shown(&app);
    Ok(next)
}

/// Looks for words on a page and goes to the first place after where the reader is. How many
/// there are follows as `browser:find`.
#[tauri::command(async)]
pub fn browser_find(app: AppHandle, id: String, text: String, match_case: bool) -> Result<()> {
    let w = view(&app, &id)?;
    if text.is_empty() {
        return native::end_find(&w);
    }
    let text: String = text.chars().take(MAX_FIND).collect();
    native::find(&w, &app, &id, text, match_case)
}

#[tauri::command(async)]
pub fn browser_find_next(app: AppHandle, id: String, back: bool) -> Result<()> {
    native::find_next(&view(&app, &id)?, back)
}

#[tauri::command(async)]
pub fn browser_find_end(app: AppHandle, id: String) -> Result<()> {
    native::end_find(&view(&app, &id)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_keys_step_through_the_usual_sizes_and_stop_at_the_ends() {
        assert_eq!(step(1.0, true), 1.1);
        assert_eq!(step(1.0, false), 0.9);
        assert_eq!(step(1.17, true), 1.25, "from between two");
        assert_eq!(step(1.17, false), 1.1);
        assert_eq!(step(5.0, true), 5.0);
        assert_eq!(step(0.25, false), 0.25);
        let mut at = 0.25;
        for _ in 0..STEPS.len() {
            at = step(at, true);
        }
        assert_eq!(at, 5.0);
    }

    #[test]
    fn a_size_that_no_page_can_have_is_repaired() {
        assert_eq!(whole(0.0), 0.25);
        assert_eq!(whole(80.0), 5.0);
        assert_eq!(whole(f64::NAN), 1.0);
        assert_eq!(whole(1.2499999), 1.25);
    }

    #[test]
    fn a_site_is_its_host_and_a_port_is_another_one() {
        assert_eq!(site_of("https://Example.com/a?b#c").unwrap(), "example.com");
        assert_eq!(site_of("http://example.com/").unwrap(), "example.com");
        assert_eq!(site_of("http://127.0.0.1:8080/").unwrap(), "127.0.0.1:8080");
        assert_eq!(site_of("nagi:newtab"), None);
        assert_eq!(site_of("about:blank"), None);
    }

    #[test]
    fn a_choice_holds_for_the_whole_site_and_the_usual_size_is_not_recorded() {
        let mut zooms = Zooms::default();
        assert_eq!(zooms.of("https://a.example/x"), 1.0);
        let kept = zooms.choose("https://a.example/x", 1.5).unwrap();
        assert_eq!(kept, ("a.example".into(), Some(1.5)));
        assert_eq!(zooms.of("https://a.example/y"), 1.5);
        assert_eq!(zooms.of("https://b.example/"), 1.0);
        zooms.usual = 1.1;
        assert_eq!(zooms.of("https://b.example/"), 1.1);
        assert_eq!(zooms.of("https://a.example/y"), 1.5);
        assert_eq!(
            zooms.choose("https://a.example/", 1.1).unwrap(),
            ("a.example".into(), None)
        );
        assert!(zooms.choose("nagi:newtab", 2.0).is_none());
    }

    #[test]
    fn sizes_are_stored_repaired_and_cleared_with_the_time_they_were_chosen() {
        let store = Store::in_memory().unwrap();
        write_zoom(&store, "a.example", Some(1.5)).unwrap();
        write_zoom(&store, "a.example", Some(1.25)).unwrap();
        write_zoom(&store, "b.example", Some(2.0)).unwrap();
        write_zoom(&store, "b.example", None).unwrap();
        store
            .conn()
            .execute_batch(
                "INSERT INTO site_zoom VALUES ('old.example', 0.9, 5), ('odd.example', 900, 5)",
            )
            .unwrap();
        let read = read_zooms(&store).unwrap();
        assert_eq!(read.get("a.example"), Some(&1.25));
        assert_eq!(read.get("b.example"), None);
        assert_eq!(read.get("odd.example"), Some(&5.0), "brought into range");
        forget_zooms(&store, Some(now_ms() - 60_000)).unwrap();
        let read = read_zooms(&store).unwrap();
        assert!(!read.contains_key("a.example") && read.contains_key("old.example"));
        forget_zooms(&store, None).unwrap();
        assert!(read_zooms(&store).unwrap().is_empty());
    }
}
