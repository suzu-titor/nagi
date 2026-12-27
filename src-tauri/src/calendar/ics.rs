//! Reads a calendar in the iCalendar form (RFC 5545) and says what happens between two days.
//! Repeating events are worked out on the clock of the place they were made for, so nine o'clock
//! stays nine o'clock when the clocks change.
use chrono::{DateTime, Duration, Local, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Utc};
use rrule::{RRule, Unvalidated};
use serde::Serialize;
use std::collections::{HashMap, HashSet};

/// More than anybody reads in a month, and an end for a rule that repeats every second.
const MOST: u16 = 500;

/// Whose clock an event goes by. One without a place goes by the clock of this computer.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Zone {
    Named(chrono_tz::Tz),
    Here,
}

impl Zone {
    fn named(name: &str) -> Option<Self> {
        name.trim_matches('"').parse().ok().map(Self::Named)
    }
    /// The moment at which this clock shows `wall`. In the hour that is skipped in spring it is
    /// the one after it.
    fn moment(self, wall: NaiveDateTime) -> Option<DateTime<Utc>> {
        fn at<Z: TimeZone>(zone: &Z, wall: NaiveDateTime) -> Option<DateTime<Utc>> {
            zone.from_local_datetime(&wall)
                .earliest()
                .or_else(|| {
                    zone.from_local_datetime(&(wall + Duration::hours(1)))
                        .earliest()
                })
                .map(|t| t.with_timezone(&Utc))
        }
        match self {
            Self::Named(zone) => at(&zone, wall),
            Self::Here => at(&Local, wall),
        }
    }
    fn wall(self, moment: DateTime<Utc>) -> NaiveDateTime {
        match self {
            Self::Named(zone) => moment.with_timezone(&zone).naive_local(),
            Self::Here => moment.with_timezone(&Local).naive_local(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum When {
    Day(NaiveDate),
    Time(NaiveDateTime, Zone),
}

impl When {
    /// What the clock on the wall shows, for a day its first minute.
    fn wall(self) -> NaiveDateTime {
        match self {
            Self::Day(day) => day.and_time(NaiveTime::MIN),
            Self::Time(wall, _) => wall,
        }
    }
    /// The same moment on another event's clock.
    fn on(self, start: When) -> NaiveDateTime {
        match (self, start) {
            (Self::Time(wall, from), Self::Time(_, to)) if from != to => {
                from.moment(wall).map_or(wall, |m| to.wall(m))
            }
            _ => self.wall(),
        }
    }
}

#[derive(Default)]
struct Raw {
    uid: String,
    title: String,
    place: String,
    start: Option<When>,
    end: Option<When>,
    length: Option<Duration>,
    rule: Option<String>,
    without: Vec<When>,
    also: Vec<When>,
    /// Which one of a repeating event this stands in for.
    instead: Option<When>,
    cancelled: bool,
}

pub struct Calendar {
    pub name: Option<String>,
    events: Vec<Raw>,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Happening {
    pub title: String,
    pub place: String,
    pub all_day: bool,
    /// For a whole day "2026-12-27". Otherwise a moment, in milliseconds.
    pub start: Moment,
    /// The first day or moment after it.
    pub end: Moment,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(untagged)]
pub enum Moment {
    Day(NaiveDate),
    Time(i64),
}

/// A line of the file: its name, its parameters and its value.
struct Line<'a> {
    name: String,
    zone: Option<&'a str>,
    value: &'a str,
}

fn line(text: &str) -> Option<Line<'_>> {
    let mut quoted = false;
    let colon = text.char_indices().find_map(|(at, c)| {
        quoted ^= c == '"';
        (c == ':' && !quoted).then_some(at)
    })?;
    let (head, value) = (&text[..colon], &text[colon + 1..]);
    let mut parts = head.split(';');
    let name = parts.next()?.to_ascii_uppercase();
    let zone = parts
        .filter_map(|p| p.split_once('='))
        .find(|(key, _)| key.eq_ignore_ascii_case("TZID"))
        .map(|(_, value)| value);
    Some(Line { name, zone, value })
}

fn words(value: &str) -> String {
    let mut out = String::new();
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => match chars.next() {
                Some('n' | 'N') => out.push('\n'),
                Some(other) => out.push(other),
                None => {}
            },
            c => out.push(c),
        }
    }
    out.trim().chars().take(300).collect()
}

fn when(value: &str, zone: Option<&str>, standing: Zone) -> Option<When> {
    let value = value.trim();
    if value.len() == 8 {
        return NaiveDate::parse_from_str(value, "%Y%m%d")
            .ok()
            .map(When::Day);
    }
    let (clock, zone) = match value.strip_suffix('Z') {
        Some(clock) => (clock, Zone::Named(chrono_tz::UTC)),
        None => (value, zone.and_then(Zone::named).unwrap_or(standing)),
    };
    NaiveDateTime::parse_from_str(clock, "%Y%m%dT%H%M%S")
        .ok()
        .map(|wall| When::Time(wall, zone))
}

/// "P1D", "PT1H30M", "P2W".
fn length(value: &str) -> Option<Duration> {
    let text = value.trim().strip_prefix('+').unwrap_or(value.trim());
    let mut seconds = 0i64;
    let mut number = 0i64;
    for c in text.strip_prefix('P')?.chars() {
        let unit = match c {
            '0'..='9' => {
                number = number
                    .checked_mul(10)?
                    .checked_add(i64::from(c.to_digit(10)?))?;
                continue;
            }
            'W' => 604_800,
            'D' => 86_400,
            'H' => 3_600,
            'M' => 60,
            'S' => 1,
            'T' => 0,
            _ => return None,
        };
        seconds = seconds.checked_add(number.checked_mul(unit)?)?;
        number = 0;
    }
    Duration::try_seconds(seconds)
}

pub fn read(text: &str) -> Option<Calendar> {
    if !text.trim_start().starts_with("BEGIN:VCALENDAR") {
        return None;
    }
    // A long line goes on in the next one, after a space.
    let whole = text
        .replace("\r\n", "\n")
        .replace("\n ", "")
        .replace("\n\t", "");
    let mut calendar = Calendar {
        name: None,
        events: Vec::new(),
    };
    let mut standing = Zone::Here;
    let mut event: Option<Raw> = None;
    // Inside an event there can be reminders with a start and a title of their own.
    let mut inner = 0usize;
    for text in whole.lines() {
        let Some(Line { name, zone, value }) = line(text) else {
            continue;
        };
        let Some(e) = event.as_mut() else {
            match name.as_str() {
                "BEGIN" if value == "VEVENT" => event = Some(Raw::default()),
                "X-WR-CALNAME" => calendar.name = Some(words(value)).filter(|n| !n.is_empty()),
                "X-WR-TIMEZONE" => standing = Zone::named(value).unwrap_or(standing),
                _ => {}
            }
            continue;
        };
        if inner > 0 && name != "BEGIN" && name != "END" {
            continue;
        }
        match name.as_str() {
            "BEGIN" => inner += 1,
            "END" if inner > 0 => inner -= 1,
            "END" => calendar.events.extend(event.take()),
            "UID" => e.uid = value.to_owned(),
            "SUMMARY" => e.title = words(value),
            "LOCATION" => e.place = words(value),
            "DTSTART" => e.start = when(value, zone, standing),
            "DTEND" => e.end = when(value, zone, standing),
            "DURATION" => e.length = length(value),
            "RRULE" => e.rule = Some(value.to_owned()),
            "EXDATE" => e
                .without
                .extend(value.split(',').filter_map(|v| when(v, zone, standing))),
            "RDATE" => e
                .also
                .extend(value.split(',').filter_map(|v| when(v, zone, standing))),
            "RECURRENCE-ID" => e.instead = when(value, zone, standing),
            "STATUS" => e.cancelled = value.eq_ignore_ascii_case("CANCELLED"),
            _ => {}
        }
    }
    Some(calendar)
}

impl Raw {
    fn lasts(&self, start: When) -> Duration {
        let one = match start {
            When::Day(_) => Duration::days(1),
            When::Time(..) => Duration::zero(),
        };
        let until = |end: When| match (start, end) {
            (When::Time(a, from), When::Time(b, to)) => to
                .moment(b)
                .zip(from.moment(a))
                .map(|(end, start)| end - start),
            _ => Some(end.wall() - start.wall()),
        };
        self.end
            .and_then(until)
            .or(self.length)
            .filter(|l| *l > Duration::zero())
            .unwrap_or(one)
    }

    /// What the clock shows at each beginning, from a little before `from` to a little after `to`.
    fn starts(&self, start: When, from: NaiveDateTime, to: NaiveDateTime) -> Vec<NaiveDateTime> {
        let first = start.wall();
        let mut all = Vec::new();
        match self.rule.as_deref().map(|rule| repeat(rule, start)) {
            Some(Some(rule)) => {
                if let Ok(set) = rule.build(first.and_utc().with_timezone(&rrule::Tz::UTC)) {
                    let near = |t: NaiveDateTime| t.and_utc().with_timezone(&rrule::Tz::UTC);
                    let found = set.after(near(from)).before(near(to)).all(MOST);
                    all.extend(found.dates.iter().map(|d| d.naive_utc()));
                } else {
                    all.push(first);
                }
            }
            _ => all.push(first),
        }
        all.extend(self.also.iter().map(|w| w.on(start)));
        let without: HashSet<_> = self.without.iter().map(|w| w.on(start)).collect();
        all.retain(|t| !without.contains(t) && *t >= from && *t <= to);
        all.sort_unstable();
        all.dedup();
        all
    }
}

/// The rule with its last day told on the event's own clock, which is how it is worked out.
fn repeat(rule: &str, start: When) -> Option<RRule<Unvalidated>> {
    let parts: Vec<String> = rule
        .split(';')
        .filter(|part| !part.is_empty())
        .map(|part| {
            let Some(until) = part.strip_prefix("UNTIL=") else {
                return Some(part.to_owned());
            };
            let last = match when(until, None, Zone::Here)? {
                When::Day(day) => day.and_hms_opt(23, 59, 59)?,
                // Without a "Z" it is the event's clock already.
                time if until.ends_with('Z') => time.on(start),
                time => time.wall(),
            };
            Some(format!("UNTIL={}", last.format("%Y%m%dT%H%M%SZ")))
        })
        .collect::<Option<_>>()?;
    parts.join(";").parse().ok()
}

impl Calendar {
    /// Everything that touches the days from `from` up to but not including `to`, in order.
    pub fn between(&self, from: NaiveDate, to: NaiveDate) -> Vec<Happening> {
        let midnight = |day: NaiveDate| {
            let wall = day.and_time(NaiveTime::MIN);
            Zone::Here.moment(wall).unwrap_or_else(|| wall.and_utc())
        };
        let (opens, closes) = (midnight(from), midnight(to));
        // One of a repeating event that was moved or changed is told on its own.
        let mut changed: HashMap<&str, HashSet<Option<DateTime<Utc>>>> = HashMap::new();
        let mark = |w: When| match w {
            When::Day(day) => Some(day.and_time(NaiveTime::MIN).and_utc()),
            When::Time(wall, zone) => zone.moment(wall),
        };
        for e in &self.events {
            if let Some(which) = e.instead {
                changed.entry(&e.uid).or_default().insert(mark(which));
            }
        }
        let mut out = Vec::new();
        for e in &self.events {
            let Some(start) = e.start.filter(|_| !e.cancelled) else {
                continue;
            };
            let lasts = e.lasts(start);
            let day = Duration::days(1);
            let reach = |d: NaiveDate| d.and_time(NaiveTime::MIN);
            let Some(early) = reach(from).checked_sub_signed(lasts + day) else {
                continue;
            };
            for wall in e.starts(start, early, reach(to) + day) {
                let this = match start {
                    When::Day(_) => When::Day(wall.date()),
                    When::Time(_, zone) => When::Time(wall, zone),
                };
                let replaced = e.instead.is_none()
                    && changed
                        .get(e.uid.as_str())
                        .is_some_and(|c| c.contains(&mark(this)));
                if replaced {
                    continue;
                }
                let (start, end, inside) = match this {
                    When::Day(first) => {
                        let after = first + Duration::days(lasts.num_days().max(1));
                        let inside = first < to && after > from;
                        (Moment::Day(first), Moment::Day(after), inside)
                    }
                    When::Time(wall, zone) => {
                        let Some(begins) = zone.moment(wall) else {
                            continue;
                        };
                        let ends = begins + lasts;
                        // Something without a length still belongs to its day.
                        let inside = begins < closes && (ends > opens || begins >= opens);
                        (
                            Moment::Time(begins.timestamp_millis()),
                            Moment::Time(ends.timestamp_millis()),
                            inside,
                        )
                    }
                };
                if inside {
                    out.push(Happening {
                        title: e.title.clone(),
                        place: e.place.clone(),
                        all_day: matches!(this, When::Day(_)),
                        start,
                        end,
                    });
                }
            }
        }
        out.sort_by_key(|h| match &h.start {
            Moment::Day(day) => midnight(*day).timestamp_millis(),
            Moment::Time(at) => *at,
        });
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(text: &str) -> NaiveDate {
        text.parse().unwrap()
    }
    fn calendar(events: &str) -> Calendar {
        let text = format!(
            "BEGIN:VCALENDAR\r\nX-WR-CALNAME:Work\r\nX-WR-TIMEZONE:Europe/London\r\n{}\r\nEND:VCALENDAR\r\n",
            events.trim().replace('\n', "\r\n")
        );
        read(&text).unwrap()
    }
    fn at(text: &str) -> Moment {
        Moment::Time(text.parse::<DateTime<Utc>>().unwrap().timestamp_millis())
    }
    fn starts(c: &Calendar, from: &str, to: &str) -> Vec<Moment> {
        c.between(day(from), day(to))
            .into_iter()
            .map(|h| h.start)
            .collect()
    }

    #[test]
    fn a_meeting_keeps_its_hour_when_the_clocks_change() {
        let c = calendar(
            "BEGIN:VEVENT\nUID:a\nSUMMARY:Stand-up\\, all of us\nLOCATION:Room 2\nDTSTART;TZID=Europe/London:20261019T090000\nDTEND;TZID=Europe/London:20261019T091500\nRRULE:FREQ=WEEKLY;UNTIL=20261103T000000Z;BYDAY=MO\nBEGIN:VALARM\nDTSTART:19700101T000000Z\nSUMMARY:Soon\nEND:VALARM\nEND:VEVENT",
        );
        assert_eq!(c.name.as_deref(), Some("Work"));
        let found = c.between(day("2026-10-01"), day("2026-12-01"));
        assert_eq!(found[0].title, "Stand-up, all of us");
        assert_eq!(found[0].place, "Room 2");
        assert_eq!(found[0].end, at("2026-10-19T08:15:00Z"));
        assert_eq!(
            starts(&c, "2026-10-01", "2026-12-01"),
            [
                at("2026-10-19T08:00:00Z"),
                at("2026-10-26T09:00:00Z"),
                at("2026-11-02T09:00:00Z"),
            ]
        );
    }

    #[test]
    fn one_of_a_series_can_be_left_out_moved_or_called_off() {
        let c = calendar(
            "BEGIN:VEVENT\nUID:a\nSUMMARY:Run\nDTSTART:20261201T070000Z\nDURATION:PT45M\nRRULE:FREQ=DAILY;COUNT=5\nEXDATE:20261202T070000Z\nEND:VEVENT\nBEGIN:VEVENT\nUID:a\nRECURRENCE-ID:20261203T070000Z\nSUMMARY:Late run\nDTSTART:20261203T180000Z\nDTEND:20261203T190000Z\nEND:VEVENT\nBEGIN:VEVENT\nUID:a\nRECURRENCE-ID:20261204T070000Z\nSTATUS:CANCELLED\nDTSTART:20261204T070000Z\nEND:VEVENT",
        );
        assert_eq!(
            starts(&c, "2026-11-20", "2026-12-20"),
            [
                at("2026-12-01T07:00:00Z"),
                at("2026-12-03T18:00:00Z"),
                at("2026-12-05T07:00:00Z"),
            ]
        );
    }

    #[test]
    fn whole_days_have_no_clock_and_reach_into_the_month() {
        let c = calendar(
            "BEGIN:VEVENT\nUID:a\nSUMMARY:Holiday\nDTSTART;VALUE=DATE:20261228\nDTEND;VALUE=DATE:20270104\nEND:VEVENT\nBEGIN:VEVENT\nUID:b\nSUMMARY:Birthday\nDTSTART;VALUE=DATE:19900115\nRRULE:FREQ=YEARLY\nEND:VEVENT",
        );
        let found = c.between(day("2027-01-01"), day("2027-02-01"));
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].start, Moment::Day(day("2026-12-28")));
        assert_eq!(found[0].end, Moment::Day(day("2027-01-04")));
        assert!(found[0].all_day);
        assert_eq!(found[1].start, Moment::Day(day("2027-01-15")));
        assert_eq!(starts(&c, "2027-01-04", "2027-01-10"), []);
    }

    #[test]
    fn odd_files_do_no_harm() {
        assert!(read("<!doctype html><title>Sign in").is_none());
        let c = calendar(
            "BEGIN:VEVENT\nUID:a\nEND:VEVENT\nBEGIN:VEVENT\nUID:b\nDTSTART:nonsense\nEND:VEVENT\nBEGIN:VEVENT\nUID:c\nSUMMARY:Too\n  long\nDTSTART:20261201T000000Z\nRRULE:FREQ=SECONDLY\nEND:VEVENT\nBEGIN:VEVENT\nUID:d\nDTSTART:20261201T120000Z\nRRULE:FREQ=NEVER;UNTIL=x\nEND:VEVENT\nno colon here",
        );
        let found = c.between(day("2026-12-01"), day("2026-12-02"));
        assert!(found.len() <= usize::from(MOST) + 1);
        assert!(found.iter().any(|h| h.title == "Too long"));
        assert_eq!(length("P999999999999999999W"), None);
    }
}
