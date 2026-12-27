//! Where the apps in windows of their own are, so that they are there again after a start.
use super::*;
use rusqlite::params;
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, SetForegroundWindow};

/// In the screens' own pixels: the frame's corner, and the size inside the frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Place {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub maximized: bool,
}

/// The part of a screen that windows can use.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Screen {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    /// How many pixels a unit of the interface has there, in percent.
    scale: i32,
}

/// So much of the title bar has to be on a screen, or the window could not be moved back.
const GRIP: (i32, i32) = (120, 24);
const SMALLEST: (i32, i32) = (200, 200);

fn overlap(from: i32, length: i32, start: i32, room: i32) -> i32 {
    (from.saturating_add(length)).min(start + room) - from.max(start)
}

impl Screen {
    fn grips(&self, p: &Place) -> bool {
        overlap(p.x, p.width, self.x, self.width) >= GRIP.0
            && overlap(p.y, GRIP.1, self.y, self.height) >= GRIP.1
    }
    fn centred(&self, p: Place) -> Place {
        Place {
            x: self.x + (self.width - p.width) / 2,
            y: self.y + (self.height - p.height) / 2,
            ..p
        }
    }
}

/// A window goes back to where it was if a person could take hold of it there. Otherwise, as
/// after a screen was unplugged, it goes to the middle of the first screen.
fn fit(place: Place, screens: &[Screen]) -> Option<(Place, Screen)> {
    let held = screens.iter().find(|s| s.grips(&place));
    let screen = *held.or(screens.first())?;
    let sized = Place {
        width: place.width.clamp(SMALLEST.0, screen.width.max(SMALLEST.0)),
        height: place
            .height
            .clamp(SMALLEST.1, screen.height.max(SMALLEST.1)),
        ..place
    };
    let placed = match held {
        Some(_) => sized,
        None => screen.centred(sized),
    };
    Some((placed, screen))
}

/// The screens, the first one being the one with the taskbar's clock.
fn screens(app: &AppHandle) -> Vec<Screen> {
    let Some(main) = app.get_window(MAIN_WINDOW) else {
        return Vec::new();
    };
    let first = main.primary_monitor().ok().flatten();
    let all = main.available_monitors().unwrap_or_default();
    first
        .into_iter()
        .chain(all)
        .map(|m| {
            let area = m.work_area();
            Screen {
                x: area.position.x,
                y: area.position.y,
                width: area.size.width as i32,
                height: area.size.height as i32,
                scale: (m.scale_factor() * 100.0).round() as i32,
            }
        })
        .collect()
}

/// Where a window is now. A maximised one keeps the size it goes back to, on the screen it fills.
fn place_of(window: &tauri::Window, before: Option<Place>) -> Option<Place> {
    if window.is_minimized().ok()? {
        return before;
    }
    let corner = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    let now = Place {
        x: corner.x,
        y: corner.y,
        width: size.width as i32,
        height: size.height as i32,
        maximized: window.is_maximized().ok()?,
    };
    if !now.maximized {
        return Some(now);
    }
    let before = before.unwrap_or(now);
    let inside = Screen {
        x: now.x,
        y: now.y,
        width: now.width,
        height: now.height,
        scale: 100,
    };
    let middle = (before.x + before.width / 2, before.y + before.height / 2);
    let here = overlap(middle.0, 1, inside.x, inside.width) > 0
        && overlap(middle.1, 1, inside.y, inside.height) > 0;
    let kept = if here { before } else { inside.centred(before) };
    Some(Place {
        maximized: true,
        ..kept
    })
}

fn write(store: &Store, id: &str, p: &Place) -> Result<()> {
    store.conn().execute(
        "INSERT OR REPLACE INTO app_windows VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![id, p.x, p.y, p.width, p.height, p.maximized],
    )?;
    Ok(())
}

fn erase(store: &Store, id: &str) -> Result<()> {
    store
        .conn()
        .execute("DELETE FROM app_windows WHERE app_id = ?1", [id])?;
    Ok(())
}

fn read(store: &Store) -> Result<Vec<(String, Place)>> {
    let conn = store.conn();
    let mut query = conn
        .prepare("SELECT app_id, x, y, width, height, maximized FROM app_windows ORDER BY rowid")?;
    let rows = query.query_map([], |r| {
        Ok((
            r.get(0)?,
            Place {
                x: r.get(1)?,
                y: r.get(2)?,
                width: r.get(3)?,
                height: r.get(4)?,
                maximized: r.get(5)?,
            },
        ))
    })?;
    // One that cannot be read is an app that opens in its panel again.
    Ok(rows.filter_map(rusqlite::Result::ok).collect())
}

/// Writes down where the windows are, if that has changed.
pub(crate) fn note_windows(app: &AppHandle) {
    let side = app.state::<SideApps>();
    let popped: Vec<_> = lock(&side.pages)
        .iter()
        .filter(|(_, page)| page.state.popped)
        .map(|(id, _)| id.clone())
        .collect();
    for id in popped {
        let before = lock(&side.places).get(&id).copied();
        let now = app
            .get_window(&window_label(&id))
            .and_then(|w| place_of(&w, before));
        if let Some(now) = now.filter(|now| before != Some(*now)) {
            lock(&side.places).insert(id.clone(), now);
            let _ = write(&app.state::<Store>(), &id, &now);
        }
    }
}

/// The app is back in its panel, or gone.
pub(super) fn forget_window(app: &AppHandle, id: &str) {
    lock(&app.state::<SideApps>().places).remove(id);
    let _ = erase(&app.state::<Store>(), id);
}

/// Opens the windows that were open when Nagi closed. The caller holds the gate.
pub(super) fn restore_windows(app: &AppHandle) {
    let store = app.state::<Store>();
    let screens = screens(app);
    for (id, place) in read(&store).unwrap_or_default() {
        let known = lock(&app.state::<SideApps>().entries).contains_key(&id);
        let there = fit(place, &screens).filter(|_| known);
        let Some((place, screen)) = there else {
            let _ = erase(&store, &id);
            continue;
        };
        lock(&app.state::<SideApps>().places).insert(id.clone(), place);
        // One that cannot be shown now is tried again at the next start.
        let _ = pop(app, &id, Some((place, f64::from(screen.scale) / 100.0)));
    }
}

/// Puts a new window exactly where it was, without taking the keyboard from anyone.
pub(super) fn put(window: &tauri::Window, place: Place) -> Result<()> {
    window.set_position(PhysicalPosition::new(place.x, place.y))?;
    window.set_size(PhysicalSize::new(place.width as u32, place.height as u32))?;
    if place.maximized {
        #[cfg(windows)]
        {
            // Windows gives a window the keyboard when it is maximised.
            let front = unsafe { GetForegroundWindow() };
            window.maximize()?;
            if !front.is_invalid() {
                let _ = unsafe { SetForegroundWindow(front) };
            }
        }
        #[cfg(not(windows))]
        window.maximize()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const LEFT: Screen = Screen {
        x: 0,
        y: 0,
        width: 1920,
        height: 1040,
        scale: 100,
    };
    const RIGHT: Screen = Screen {
        x: 1920,
        y: -200,
        width: 2560,
        height: 1400,
        scale: 150,
    };
    fn place(x: i32, y: i32, width: i32, height: i32) -> Place {
        Place {
            x,
            y,
            width,
            height,
            maximized: false,
        }
    }

    #[test]
    fn a_window_returns_to_where_it_was() {
        let there = place(2100, -150, 960, 720);
        assert_eq!(fit(there, &[LEFT, RIGHT]), Some((there, RIGHT)));
        let half_out = place(-500, 300, 960, 720);
        assert_eq!(fit(half_out, &[LEFT]), Some((half_out, LEFT)));
    }

    #[test]
    fn a_window_whose_screen_is_gone_comes_to_the_middle_of_the_first() {
        let there = place(2100, -150, 960, 720);
        assert_eq!(fit(there, &[LEFT]), Some((place(480, 160, 960, 720), LEFT)));
        // Its title bar would be above the screen, where nobody can take hold of it.
        let above = place(300, -300, 960, 720);
        assert_eq!(fit(above, &[LEFT]), Some((place(480, 160, 960, 720), LEFT)));
        assert_eq!(fit(there, &[]), None);
    }

    #[test]
    fn a_size_that_no_screen_has_is_repaired() {
        let (huge, _) = fit(place(10, 10, i32::MAX, 90_000), &[LEFT]).unwrap();
        assert_eq!((huge.width, huge.height), (1920, 1040));
        let (none, _) = fit(place(10, 10, 0, -5), &[LEFT]).unwrap();
        assert_eq!((none.width, none.height), SMALLEST);
    }

    #[test]
    fn places_are_kept_changed_and_forgotten() {
        let store = Store::in_memory().unwrap();
        let first = place(-40, 20, 960, 720);
        let full = Place {
            maximized: true,
            ..first
        };
        write(&store, "a", &first).unwrap();
        write(&store, "b", &first).unwrap();
        write(&store, "a", &full).unwrap();
        erase(&store, "b").unwrap();
        assert_eq!(read(&store).unwrap(), [("a".to_owned(), full)]);
    }
}
