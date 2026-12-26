//! What Mist stopped, for its report. A page's own list lives in memory for as long as the page
//! does. The last thirty days are kept by day and tracker, never with the page they came from.
use super::Shield;
use crate::{error::Result, store::Store};
use rusqlite::params;
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager};

/// Ads that a site serves from its own address go under this name.
pub const OWN: &str = "";
/// Days in the report, with today. Older ones are deleted.
const DAYS: u32 = 30;
/// How many trackers of the last thirty days are named.
const NAMED: u32 = 50;
/// A page can invent hosts without end. Past this many their requests are only counted.
const PER_PAGE: usize = 400;
/// Counting must never hold up a page, so it is written down a little later.
const LATER: Duration = Duration::from_secs(4);

pub type Counts = HashMap<String, u32>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tracker {
    /// The registered domain, or nothing for the site's own address.
    pub name: String,
    pub stopped: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Day {
    /// Year, month and day by this computer's clock.
    pub day: String,
    pub stopped: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    /// Who was stopped on the page asked about, most first.
    pub page: Vec<Tracker>,
    pub page_stopped: u32,
    /// One for each of the last thirty days, oldest first.
    pub days: Vec<Day>,
    pub stopped: i64,
    /// How many different trackers were stopped in those days.
    pub trackers: i64,
    /// The ones stopped most often.
    pub most: Vec<Tracker>,
}

/// What still has to be written down.
#[derive(Default)]
pub struct Tally {
    waiting: Mutex<Counts>,
    due: AtomicBool,
}

impl Tally {
    /// Counts one stopped request. Says true to whoever should see to it being written.
    pub fn add(&self, tracker: &str) -> bool {
        let mut waiting = self.waiting.lock().unwrap_or_else(|e| e.into_inner());
        count(&mut waiting, tracker, usize::MAX);
        !self.due.swap(true, Ordering::AcqRel)
    }

    pub fn write(&self, store: &Store) -> Result<()> {
        self.due.store(false, Ordering::Release);
        let counts = std::mem::take(&mut *self.waiting.lock().unwrap_or_else(|e| e.into_inner()));
        if counts.is_empty() {
            return Ok(());
        }
        let mut conn = store.conn();
        let tx = conn.transaction()?;
        {
            let mut add = tx.prepare(
                "INSERT INTO shield_days (day, tracker, stopped)
                 VALUES (date('now', 'localtime'), ?1, ?2)
                 ON CONFLICT (day, tracker) DO UPDATE SET stopped = stopped + excluded.stopped",
            )?;
            for (tracker, stopped) in &counts {
                add.execute(params![tracker, stopped])?;
            }
            tx.execute(
                "DELETE FROM shield_days WHERE day <= date('now', 'localtime', ?1)",
                [format!("-{DAYS} days")],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// History is being cleared, so what was only just counted goes too.
    pub fn drop_waiting(&self) {
        self.waiting
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
    }
}

pub fn count(counts: &mut Counts, tracker: &str, most: usize) {
    if let Some(n) = counts.get_mut(tracker) {
        *n = n.saturating_add(1);
    } else if counts.len() < most {
        counts.insert(tracker.to_owned(), 1);
    }
}

pub fn count_on_page(counts: &mut Counts, tracker: &str) {
    count(counts, tracker, PER_PAGE);
}

/// Who a request went to: the registered domain, or `OWN` when that is the page's as well.
pub fn tracker_of(url: &str, page_url: &str) -> String {
    let Some(to) = adblock::url_parser::parse_url(url) else {
        return OWN.to_owned();
    };
    let own = adblock::url_parser::parse_url(page_url).is_some_and(|p| p.domain() == to.domain());
    if own {
        OWN.to_owned()
    } else {
        to.domain().to_ascii_lowercase()
    }
}

/// Writes what was counted in a few seconds, away from the page.
pub fn write_later(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(LATER);
        write_now(&app);
    });
}

pub fn write_now(app: &AppHandle) {
    if let (Some(shield), Some(store)) = (app.try_state::<Shield>(), app.try_state::<Store>()) {
        let _ = shield.tally.write(&store);
    }
}

/// Goes with the history of the same days. A day that was partly cleared goes whole.
pub fn forget(store: &Store, since: Option<i64>, until: Option<i64>) -> Result<()> {
    store.conn().execute(
        "DELETE FROM shield_days
         WHERE (?1 IS NULL OR day >= date(?1 / 1000, 'unixepoch', 'localtime'))
           AND (?2 IS NULL OR day <= date(?2 / 1000, 'unixepoch', 'localtime'))",
        params![since, until],
    )?;
    Ok(())
}

pub fn by_most(counts: Counts) -> Vec<Tracker> {
    let mut rows: Vec<_> = counts
        .into_iter()
        .map(|(name, stopped)| Tracker {
            name,
            stopped: stopped.into(),
        })
        .collect();
    rows.sort_by(|a, b| b.stopped.cmp(&a.stopped).then_with(|| a.name.cmp(&b.name)));
    rows
}

pub fn report(store: &Store, page: Counts, page_stopped: u32) -> Result<Report> {
    let conn = store.conn();
    let days = conn
        .prepare(
            "WITH RECURSIVE days(day) AS (
               SELECT date('now', 'localtime', ?1)
               UNION ALL
               SELECT date(day, '+1 day') FROM days WHERE day < date('now', 'localtime')
             )
             SELECT days.day, coalesce(sum(s.stopped), 0)
             FROM days LEFT JOIN shield_days s ON s.day = days.day
             GROUP BY days.day ORDER BY days.day",
        )?
        .query_map([format!("-{} days", DAYS - 1)], |r| {
            Ok(Day {
                day: r.get(0)?,
                stopped: r.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let trackers = conn.query_row(
        "SELECT count(DISTINCT tracker) FROM shield_days WHERE tracker <> ''
         AND day > date('now', 'localtime', ?1)",
        [format!("-{DAYS} days")],
        |r| r.get(0),
    )?;
    let most = conn
        .prepare(
            "SELECT tracker, sum(stopped) AS n FROM shield_days
             WHERE day > date('now', 'localtime', ?1)
             GROUP BY tracker ORDER BY n DESC, tracker LIMIT ?2",
        )?
        .query_map(params![format!("-{DAYS} days"), NAMED], |r| {
            Ok(Tracker {
                name: r.get(0)?,
                stopped: r.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Report {
        page: by_most(page),
        page_stopped,
        stopped: days.iter().map(|d| d.stopped).sum(),
        days,
        trackers,
        most,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(store: &Store, back: u32, tracker: &str, stopped: u32) {
        store
            .conn()
            .execute(
                "INSERT INTO shield_days VALUES (date('now', 'localtime', ?1), ?2, ?3)",
                params![format!("-{back} days"), tracker, stopped],
            )
            .unwrap();
    }

    #[test]
    fn a_tracker_is_named_by_its_domain_and_the_page_never_is() {
        let page = "https://www.news.example/story";
        assert_eq!(
            tracker_of("https://stats.g.doubleclick.net/dc.js", page),
            "doubleclick.net"
        );
        assert_eq!(tracker_of("https://a.b.ads.co.uk/x", page), "ads.co.uk");
        assert_eq!(tracker_of("https://ads.news.example/x.js", page), OWN);
        assert_eq!(tracker_of("not an address", page), OWN);
    }

    #[test]
    fn what_was_counted_is_written_once_and_added_up() {
        let store = Store::in_memory().unwrap();
        let tally = Tally::default();
        assert!(tally.add("ads.example"), "the first one asks to be written");
        assert!(!tally.add("ads.example"), "the second is already due");
        tally.write(&store).unwrap();
        tally.write(&store).unwrap();
        assert!(tally.add(OWN));
        tally.write(&store).unwrap();

        let now = report(&store, Counts::new(), 0).unwrap();
        assert_eq!(now.stopped, 3);
        assert_eq!(now.trackers, 1, "a site's own ads are not a tracker");
        assert_eq!(now.most[0].name, "ads.example");
        assert_eq!(now.most[0].stopped, 2);
        assert_eq!(now.days.last().unwrap().stopped, 3);
    }

    #[test]
    fn the_report_has_thirty_days_and_older_ones_are_deleted() {
        let store = Store::in_memory().unwrap();
        at(&store, 29, "first.example", 4);
        at(&store, 30, "gone.example", 9);
        let now = report(&store, Counts::new(), 0).unwrap();
        assert_eq!(now.days.len(), 30);
        assert_eq!(now.days[0].stopped, 4);
        assert_eq!((now.stopped, now.trackers), (4, 1));

        let tally = Tally::default();
        tally.add("new.example");
        tally.write(&store).unwrap();
        let left: i64 = store
            .conn()
            .query_row("SELECT count(*) FROM shield_days", [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 2);
    }

    #[test]
    fn it_goes_with_the_history_of_the_same_days() {
        let store = Store::in_memory().unwrap();
        at(&store, 0, "today.example", 1);
        at(&store, 3, "before.example", 1);
        let tally = Tally::default();
        tally.add("waiting.example");
        tally.drop_waiting();
        tally.write(&store).unwrap();

        crate::history::delete_range(&store, crate::store::now_ms() - 3_600_000, None).unwrap();
        // Just after midnight an hour ago was yesterday, which holds nothing here either way.
        let left = report(&store, Counts::new(), 0).unwrap();
        assert_eq!(left.most.len(), 1);
        assert_eq!(left.most[0].name, "before.example");
        crate::history::clear_all(&store).unwrap();
        assert_eq!(report(&store, Counts::new(), 0).unwrap().stopped, 0);
    }

    #[test]
    fn a_page_that_invents_hosts_does_not_fill_the_memory() {
        let mut counts = Counts::new();
        for n in 0..PER_PAGE + 50 {
            count_on_page(&mut counts, &format!("h{n}.example"));
        }
        assert_eq!(counts.len(), PER_PAGE);
    }
}
