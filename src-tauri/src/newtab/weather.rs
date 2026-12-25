//! Weather from Open-Meteo, which needs no key. What leaves the computer is the name
//! the person types when choosing a place, and that place's coordinates. The last
//! answer is kept, so the page can show it at once and ask again only when it is old.
use super::{files, http, NewTabData};
use crate::{
    error::{AppError, Result},
    store::now_ms,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, path::Path};
use tauri::State;

/// How long an answer is good for.
const FRESH_MS: i64 = 15 * 60_000;
const KEPT_PLACES: usize = 6;
const CACHE_LIMIT: u64 = 64 * 1024;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub name: String,
    /// The wider area and country, for telling two places of one name apart.
    pub area: String,
    pub latitude: f64,
    pub longitude: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Day {
    /// "2026-12-25", in the place's own time.
    pub date: String,
    pub code: u16,
    pub high: f64,
    pub low: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Weather {
    pub temperature: f64,
    pub feels_like: f64,
    pub humidity: f64,
    /// km/h, or mph with Fahrenheit.
    pub wind: f64,
    /// A WMO weather code.
    pub code: u16,
    pub is_day: bool,
    pub days: Vec<Day>,
    pub fetched_at: i64,
    /// Why this is an old answer, when asking again did not work.
    #[serde(default, skip_deserializing)]
    pub problem: Option<String>,
}

fn odd() -> AppError {
    AppError::Unavailable("Open-Meteo sent an answer Nagi could not read.".into())
}

fn short(value: &Value) -> String {
    value.as_str().unwrap_or("").chars().take(80).collect()
}

fn parse_places(body: &str) -> Result<Vec<Place>> {
    let answer: Value = serde_json::from_str(body).map_err(|_| odd())?;
    let Some(results) = answer.get("results") else {
        return Ok(Vec::new());
    };
    Ok(results
        .as_array()
        .ok_or_else(odd)?
        .iter()
        .filter_map(|r| {
            let name = short(&r["name"]);
            let area = [short(&r["admin1"]), short(&r["country"])]
                .into_iter()
                .filter(|part| !part.is_empty() && *part != name)
                .collect::<Vec<_>>()
                .join(", ");
            let latitude = r["latitude"].as_f64()?;
            let longitude = r["longitude"].as_f64()?;
            (!name.is_empty()).then_some(Place {
                name,
                area,
                latitude,
                longitude,
            })
        })
        .take(8)
        .collect())
}

fn parse_forecast(body: &str, now: i64) -> Result<Weather> {
    let answer: Value = serde_json::from_str(body).map_err(|_| odd())?;
    let current = &answer["current"];
    let number = |key: &str| current[key].as_f64().ok_or_else(odd);
    let daily = &answer["daily"];
    let days = daily["time"]
        .as_array()
        .ok_or_else(odd)?
        .iter()
        .enumerate()
        .filter_map(|(i, date)| {
            Some(Day {
                date: date.as_str()?.chars().take(10).collect(),
                code: daily["weather_code"][i].as_u64()? as u16,
                high: daily["temperature_2m_max"][i].as_f64()?,
                low: daily["temperature_2m_min"][i].as_f64()?,
            })
        })
        .take(7)
        .collect::<Vec<_>>();
    Ok(Weather {
        temperature: number("temperature_2m")?,
        feels_like: number("apparent_temperature")?,
        humidity: number("relative_humidity_2m")?,
        wind: number("wind_speed_10m")?,
        code: number("weather_code")? as u16,
        is_day: number("is_day")? != 0.0,
        days,
        fetched_at: now,
        problem: None,
    })
}

/// Two decimals is about a kilometre, which is all the weather needs.
fn coordinates(latitude: f64, longitude: f64) -> Result<(String, String)> {
    let real = latitude.abs() <= 90.0 && longitude.abs() <= 180.0;
    real.then(|| (format!("{latitude:.2}"), format!("{longitude:.2}")))
        .ok_or_else(|| AppError::Invalid("That is not a place on Earth.".into()))
}

fn forecast_path(latitude: &str, longitude: &str, fahrenheit: bool) -> String {
    let units = if fahrenheit {
        "&temperature_unit=fahrenheit&wind_speed_unit=mph"
    } else {
        ""
    };
    format!(
        "/v1/forecast?latitude={latitude}&longitude={longitude}\
         &current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day\
         &daily=weather_code,temperature_2m_max,temperature_2m_min&forecast_days=5&timezone=auto{units}"
    )
}

type Cache = BTreeMap<String, Weather>;

fn cached(folder: &Path) -> Cache {
    // A cache that can't be read is only an empty one.
    files::read(&folder.join("weather.json"), CACHE_LIMIT)
        .ok()
        .flatten()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn remember(folder: &Path, key: &str, weather: &Weather) -> Result<()> {
    let mut cache = cached(folder);
    cache.insert(key.to_owned(), weather.clone());
    while cache.len() > KEPT_PLACES {
        let oldest = cache
            .iter()
            .min_by_key(|(_, w)| w.fetched_at)
            .map(|(k, _)| k.clone());
        match oldest {
            Some(k) => cache.remove(&k),
            None => break,
        };
    }
    files::write(&folder.join("weather.json"), &serde_json::to_vec(&cache)?)
}

/// The kept answer, or a new one from `ask` when it is old and asking is allowed.
fn answer(
    folder: &Path,
    key: &str,
    fetch: bool,
    now: i64,
    ask: impl FnOnce() -> Result<Weather>,
) -> Result<Option<Weather>> {
    let old = cached(folder).remove(key);
    let fresh = old
        .as_ref()
        .is_some_and(|w| now.saturating_sub(w.fetched_at) < FRESH_MS);
    if !fetch || fresh {
        return Ok(old);
    }
    match ask() {
        Ok(new) => {
            remember(folder, key, &new)?;
            Ok(Some(new))
        }
        Err(e) => match old {
            Some(mut old) => {
                old.problem = Some(e.to_string());
                Ok(Some(old))
            }
            None => Err(e),
        },
    }
}

#[tauri::command(async)]
pub fn newtab_places(query: String) -> Result<Vec<Place>> {
    let query = query.trim();
    if !(2..=80).contains(&query.chars().count()) {
        return Ok(Vec::new());
    }
    let path = format!(
        "/v1/search?name={}&count=8&language=en&format=json",
        http::encode(query)
    );
    parse_places(&http::get(http::PLACES_HOST, &path)?)
}

/// `fetch` false only looks at what is kept, so the first paint never waits.
#[tauri::command(async)]
pub fn newtab_weather(
    data: State<'_, NewTabData>,
    latitude: f64,
    longitude: f64,
    fahrenheit: bool,
    fetch: bool,
) -> Result<Option<Weather>> {
    let (latitude, longitude) = coordinates(latitude, longitude)?;
    let key = format!(
        "{latitude},{longitude},{}",
        if fahrenheit { "f" } else { "c" }
    );
    // Held while asking, so two new tabs share one request.
    let _one = data.weather.lock().unwrap_or_else(|e| e.into_inner());
    answer(&data.folder, &key, fetch, now_ms(), || {
        let path = forecast_path(&latitude, &longitude, fahrenheit);
        parse_forecast(&http::get(http::FORECAST_HOST, &path)?, now_ms())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const FORECAST: &str = r#"{"current":{"temperature_2m":7.4,"apparent_temperature":4.1,
        "relative_humidity_2m":81,"wind_speed_10m":14.8,"weather_code":61,"is_day":0},
        "daily":{"time":["2026-12-25","2026-12-26"],"weather_code":[61,3],
        "temperature_2m_max":[9.0,8.2],"temperature_2m_min":[3.1,1.0]}}"#;

    #[test]
    fn reads_a_forecast_and_refuses_odd_ones() {
        let w = parse_forecast(FORECAST, 10).unwrap();
        assert_eq!(
            (w.temperature, w.code, w.is_day, w.days.len()),
            (7.4, 61, false, 2)
        );
        assert_eq!(
            w.days[1],
            Day {
                date: "2026-12-26".into(),
                code: 3,
                high: 8.2,
                low: 1.0
            }
        );
        for bad in ["", "[]", "{}", r#"{"error":true}"#, "<html>"] {
            assert!(parse_forecast(bad, 10).is_err(), "{bad}");
        }
    }

    #[test]
    fn reads_places_and_names_their_area() {
        let body = r#"{"results":[
            {"name":"Porto","admin1":"Porto","country":"Portugal","latitude":41.15,"longitude":-8.61},
            {"name":"Porto","admin1":"Corsica","country":"France","latitude":42.26,"longitude":8.69},
            {"name":"nowhere"}]}"#;
        let places = parse_places(body).unwrap();
        assert_eq!(places.len(), 2);
        assert_eq!(places[0].area, "Portugal");
        assert_eq!(places[1].area, "Corsica, France");
        assert!(parse_places(r#"{"generationtime_ms":0.3}"#)
            .unwrap()
            .is_empty());
        assert!(parse_places("no").is_err());
    }

    #[test]
    fn sends_only_rounded_real_places_and_encodes_what_is_typed() {
        assert_eq!(
            coordinates(41.14961, -8.61099).unwrap(),
            ("41.15".into(), "-8.61".into())
        );
        for (lat, lon) in [(91.0, 0.0), (0.0, 181.0), (f64::NAN, 0.0)] {
            assert!(coordinates(lat, lon).is_err());
        }
        assert_eq!(http::encode("São &x=1"), "S%C3%A3o+%26x%3D1");
        assert!(forecast_path("1.00", "2.00", true).contains("fahrenheit"));
        assert!(!forecast_path("1.00", "2.00", false).contains("fahrenheit"));
    }

    #[test]
    fn asks_only_when_allowed_and_the_kept_answer_is_old() {
        let dir = tempfile::tempdir().unwrap();
        let at = |time| parse_forecast(FORECAST, time);
        let never = || -> Result<Weather> { panic!("must not ask") };

        assert_eq!(answer(dir.path(), "a", false, 0, never).unwrap(), None);
        let first = answer(dir.path(), "a", true, 0, || at(0)).unwrap().unwrap();
        assert_eq!(first.fetched_at, 0);
        // Fresh: served without asking.
        assert!(answer(dir.path(), "a", true, FRESH_MS - 1, never)
            .unwrap()
            .is_some());
        // Old, and not allowed to ask.
        assert!(answer(dir.path(), "a", false, FRESH_MS * 9, never)
            .unwrap()
            .is_some());
        // Old, and asking fails: the old answer says so.
        let kept = answer(dir.path(), "a", true, FRESH_MS * 2, || Err(odd()))
            .unwrap()
            .unwrap();
        assert!(kept.problem.is_some() && kept.fetched_at == 0);
        // Nothing kept, and asking fails.
        assert!(answer(dir.path(), "b", true, 0, || Err(odd())).is_err());
    }

    #[test]
    fn keeps_only_the_latest_places() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..KEPT_PLACES + 3 {
            let weather = parse_forecast(FORECAST, i as i64).unwrap();
            remember(dir.path(), &format!("p{i}"), &weather).unwrap();
        }
        let cache = cached(dir.path());
        assert_eq!(cache.len(), KEPT_PLACES);
        assert!(!cache.contains_key("p0") && cache.contains_key("p8"));
    }
}
