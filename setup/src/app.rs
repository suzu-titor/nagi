//! What happens in the window: night and wind until Nagi is wanted, the wind dropping while it
//! settles in, and then a still sea at dawn, under which Nagi opens.

use crate::{
    install::{self, Here, State},
    view::*,
};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};

/// The left edge of all the words.
const LEFT: f32 = 64.0;
/// Between one part coming in and the next, and how long each takes. As in the welcome.
const BEAT: f32 = 0.07;
const ARRIVE: f32 = 0.72;
const LEAVE: f32 = 0.18;
/// The dawn.
const DAWN: f32 = 2.6;
/// So long at least the wind takes to drop, however fast the computer.
const SETTLE: f32 = 2.4;
/// Nagi is asked to open this long into the dawn, so that it is there at the end of it.
const OPEN: f32 = 1.1;
/// The window fades into Nagi's own.
const FADE: f32 = 0.55;
/// Longer than this nobody waits for Nagi's window.
const PATIENCE: f32 = 20.0;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Act {
    Install,
    Website,
    Minimise,
    Close,
}

/// How wide and how tall words come out.
pub type Measure = Box<dyn Fn(Font, &str) -> [f32; 2]>;

/// What the window has to do for it.
pub enum Wish {
    Minimise,
    Close,
    Website,
    Open(PathBuf),
    /// This much of the window can still be seen.
    Fade(f32),
}

#[derive(Clone, Default)]
struct Page {
    title: String,
    text: String,
    note: String,
    buttons: Vec<(Act, Kind, String)>,
}

enum Stage {
    Ready,
    Working(Arc<Mutex<State>>),
    /// Installed. Seconds since then.
    Dawn {
        program: PathBuf,
        opened: bool,
        /// Seconds since Nagi's window was seen.
        seen: Option<f32>,
    },
    Failed,
}

struct Shown {
    act: Act,
    kind: Kind,
    label: String,
    at: [f32; 4],
    warm: f32,
    press: f32,
}

#[cfg(any(test, feature = "pictures"))]
const PRETEXT: &str =
    "The files could not be put in place (number 2). Close Nagi if it is open, then try again.";

pub struct App {
    stage: Stage,
    /// Seconds since the stage began, and since the page came.
    since: f32,
    age: f32,
    page: Page,
    leaving: Option<(Page, Vec<Shown>, f32)>,
    /// Shown once the ink has changed over.
    next: Option<Page>,
    shown: Vec<Shown>,
    caption: Vec<Shown>,
    time: f32,
    wind: f32,
    dawn: f32,
    lit: f32,
    glow: f32,
    lone: f32,
    day: f32,
    rings: [[f32; 4]; 8],
    ring: usize,
    dark_windows: bool,
    /// The person wants no movement.
    still: bool,
    old: Option<Here>,
    measure: Measure,
    /// The page changed, and with it what a keyboard and a screen reader can reach.
    pub turned: bool,
}

/// What the pointer and the keyboard are at.
#[derive(Default, Clone, Copy)]
pub struct Hand {
    pub at: Option<[f32; 2]>,
    pub down: bool,
    pub focus: Option<Act>,
}

fn ease(t: f32) -> f32 {
    1.0 - (1.0 - t.clamp(0.0, 1.0)).powi(3)
}

fn soft(t: f32) -> f32 {
    let t = t.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn inside([x, y]: [f32; 2], [left, top, w, h]: [f32; 4]) -> bool {
    x >= left && x < left + w && y >= top && y < top + h
}

impl App {
    pub fn new(old: Option<Here>, dark_windows: bool, still: bool, measure: Measure) -> Self {
        let caption = [(Act::Minimise, Kind::Minimise), (Act::Close, Kind::Close)];
        let caption = caption.into_iter().zip([WIDTH - 98.0, WIDTH - 52.0]);
        let mut app = Self {
            stage: Stage::Ready,
            since: 0.0,
            age: 0.0,
            page: Page::default(),
            leaving: None,
            next: None,
            shown: Vec::new(),
            caption: caption
                .map(|((act, kind), left)| Shown {
                    act,
                    kind,
                    label: String::new(),
                    at: [left, 8.0, 46.0, 36.0],
                    warm: 0.0,
                    press: 0.0,
                })
                .collect(),
            time: 40.0,
            wind: if still { 0.0 } else { 0.8 },
            dawn: 0.0,
            lit: 0.0,
            glow: 0.0,
            lone: 0.0,
            day: 0.0,
            rings: Default::default(),
            ring: 0,
            dark_windows,
            still,
            old,
            measure,
            turned: true,
        };
        app.turn(app.first());
        app
    }

    fn first(&self) -> Page {
        let app = install::DISPLAY_NAME;
        let size = match install::megabytes() {
            0 => String::new(),
            mb => format!("{mb} MB, for your account only"),
        };
        let (label, note) = match &self.old {
            None => (format!("Install {app}"), size),
            Some(old) if old.version == install::VERSION => (
                "Install again".into(),
                "This version is here already. Your tabs and settings stay.".into(),
            ),
            Some(old) => (
                format!("Update {app}"),
                format!(
                    "From {} to {}. Your tabs and settings stay.",
                    old.version,
                    install::VERSION
                ),
            ),
        };
        Page {
            title: "Not just a browser".into(),
            text: "Your tabs, research, code and conversations, together in one calm window."
                .into(),
            note,
            buttons: vec![(Act::Install, Kind::Main, label)],
        }
    }

    /// Puts the buttons of a page in their places on the water.
    fn lay(&self, page: &Page) -> Vec<Shown> {
        let mut left = LEFT;
        page.buttons
            .iter()
            .map(|(act, kind, label)| {
                let wide = (self.measure)(Font::Label, label)[0] + 44.0;
                let at = [left, HORIZON + 40.0, wide.round(), 46.0];
                left += at[2] + 8.0;
                Shown {
                    act: *act,
                    kind: *kind,
                    label: label.clone(),
                    at,
                    warm: 0.0,
                    press: 0.0,
                }
            })
            .collect()
    }

    fn turn(&mut self, to: Page) {
        self.leave();
        self.shown = self.lay(&to);
        self.page = to;
        // The old words go first.
        self.age = if self.leaving.is_some() {
            -LEAVE
        } else {
            -0.35
        };
        self.turned = true;
    }

    fn leave(&mut self) {
        let old = std::mem::take(&mut self.page);
        let buttons = std::mem::take(&mut self.shown);
        if !old.title.is_empty() {
            self.leaving = Some((old, buttons, 0.0));
        }
        self.turned = true;
    }

    fn go(&mut self, to: Stage) {
        self.stage = to;
        self.since = 0.0;
    }

    pub fn busy(&self) -> bool {
        matches!(self.stage, Stage::Working(_) | Stage::Dawn { .. })
    }

    /// What can be pressed now, for the keyboard and for screen readers.
    pub fn controls(&self) -> impl Iterator<Item = (Act, &str, [f32; 4])> {
        let free = !self.busy();
        self.shown
            .iter()
            .chain(&self.caption)
            .filter(move |b| free || b.act != Act::Close)
            .map(|b| {
                let label = match b.act {
                    Act::Minimise => "Minimise",
                    Act::Close => "Close",
                    _ => &b.label,
                };
                (b.act, label, b.at)
            })
    }

    /// The words of the page, to be read aloud.
    pub fn spoken(&self) -> String {
        let all = [&self.page.title, &self.page.text, &self.page.note];
        let all: Vec<_> = all
            .iter()
            .filter(|w| !w.is_empty())
            .map(|w| w.as_str())
            .collect();
        all.join(". ")
    }

    pub fn act(&mut self, act: Act) -> Option<Wish> {
        if act != Act::Minimise && self.busy() {
            return None;
        }
        match act {
            Act::Minimise => return Some(Wish::Minimise),
            Act::Close => return Some(Wish::Close),
            Act::Website => return Some(Wish::Website),
            Act::Install => {}
        }
        // The press goes out over the water.
        if let Some([x, y, w, h]) = self.shown.iter().find(|b| b.act == act).map(|b| b.at) {
            self.touch([x + w / 2.0, y + h / 2.0], 1.5);
        }
        self.go(Stage::Working(install::begin()));
        self.turn(Page {
            title: "The wind drops".into(),
            text: format!("{} is settling in on this computer.", install::DISPLAY_NAME),
            ..Default::default()
        });
        None
    }

    pub fn touch(&mut self, [x, y]: [f32; 2], strength: f32) {
        if self.still || y < HORIZON + 4.0 {
            return;
        }
        let last = self.rings[(self.ring + 7) % 8];
        if last[3] > 0.0 && last[2] < 0.35 && (last[0] - x).hypot((last[1] - y) * 3.0) < 46.0 {
            return;
        }
        self.rings[self.ring] = [x, y, 0.0, strength];
        self.ring = (self.ring + 1) % 8;
    }

    /// Moves everything on by `passed` seconds. `sees` tells whether a program has a window.
    pub fn step(
        &mut self,
        passed: f32,
        hand: Hand,
        sees: &dyn Fn(&std::path::Path) -> bool,
    ) -> Option<Wish> {
        self.since += passed;
        self.age += passed;
        if !self.still {
            self.time += passed;
        }
        for ring in &mut self.rings {
            ring[2] += passed;
            if ring[2] > 4.5 {
                ring[3] = 0.0;
            }
        }
        if let Some((_, _, age)) = &mut self.leaving {
            *age += passed;
            if *age > LEAVE {
                self.leaving = None;
            }
        }
        let near = |rate: f32| 1.0 - (-passed * rate).exp();
        for button in self.shown.iter_mut().chain(&mut self.caption) {
            let over = hand.at.is_some_and(|at| inside(at, button.at));
            let to = |on: bool| if on { 1.0 } else { 0.0 };
            button.warm += (to(over) - button.warm) * near(16.0);
            button.press += (to(over && hand.down) - button.press) * near(26.0);
        }

        let mut wish = None;
        let mut wind = if self.still { 0.0 } else { 0.8 };
        let (mut lit, mut glow, mut lone) = (0.0, 0.0, 0.0);
        let mut then = None;
        match &mut self.stage {
            Stage::Ready | Stage::Failed => {}
            Stage::Working(state) => {
                let state = state.lock().unwrap().clone();
                if state.fetching {
                    lone = 1.0;
                    let first = format!(
                        "First comes WebView2 from Microsoft, which draws {}’s windows. That can take a few minutes.",
                        install::DISPLAY_NAME
                    );
                    if self.age > 1.0 && self.page.text != first {
                        then = Some((None, Some(first)));
                    }
                } else {
                    glow = 1.0;
                }
                lit = state.done.min(self.since / SETTLE);
                wind *= (1.0 - lit).powi(2);
                match state.end {
                    Some(Ok(program)) if self.lit > 0.985 => {
                        then = Some((
                            Some(Stage::Dawn {
                                program,
                                opened: false,
                                seen: None,
                            }),
                            None,
                        ));
                    }
                    Some(Err(why)) => then = Some((Some(Stage::Failed), Some(why))),
                    _ => {}
                }
            }
            Stage::Dawn {
                program,
                opened,
                seen,
            } => {
                wind = 0.0;
                lit = 1.0;
                glow = 1.0 - soft(self.since / 1.6);
                let way = if self.still { 0.6 } else { DAWN };
                self.dawn = soft(self.since / way);
                if !*opened && self.since > OPEN.min(way) {
                    *opened = true;
                    wish = Some(Wish::Open(program.clone()));
                }
                if *opened && seen.is_none() && sees(program) {
                    *seen = Some(0.0);
                }
                if let Some(seen) = seen {
                    *seen += passed;
                }
                // The desktop needs a moment to bring its window up behind this one.
                let from = seen.map(|s| s - 0.25);
                if self.since > way + 0.5
                    && let Some(from) = from.filter(|f| *f > 0.0)
                {
                    let from = from.min(self.since - way - 0.5);
                    wish = Some(Wish::Fade(1.0 - ease(from / FADE)));
                } else if self.since > PATIENCE {
                    wish = Some(Wish::Close);
                }
            }
        }
        match then {
            Some((None, Some(text))) => {
                let title = self.page.title.clone();
                self.turn(Page {
                    title,
                    text,
                    ..Default::default()
                });
            }
            Some((Some(Stage::Failed), Some(text))) => {
                self.go(Stage::Failed);
                self.turn(Page {
                    title: format!("{} isn’t installed", install::DISPLAY_NAME),
                    text,
                    note: String::new(),
                    buttons: vec![
                        (Act::Install, Kind::Main, "Try again".into()),
                        (Act::Website, Kind::Quiet, "Open the website".into()),
                    ],
                });
            }
            Some((Some(stage), _)) => {
                self.go(stage);
                self.leave();
                self.next = Some(Page {
                    title: "Still water".into(),
                    text: format!("{} is opening.", install::DISPLAY_NAME),
                    ..Default::default()
                });
            }
            _ => {}
        }
        // The line never jumps and never goes back while it fills.
        let rate = if lit < self.lit { 6.0 } else { 3.6 };
        self.lit += (lit - self.lit) * near(rate);
        if lit >= 1.0 && self.lit > 0.98 {
            self.lit = (self.lit + passed * 0.12).min(1.0);
        }
        self.glow += (glow - self.glow) * near(5.0);
        self.lone += (lone - self.lone) * near(3.0);
        self.wind += (wind - self.wind) * near(1.5);
        let dark = crate::sky::at(self.dawn, self.dark_windows).dark;
        self.day += (if dark { 0.0 } else { 1.0 } - self.day) * near(9.0);
        if self.dawn > 0.62
            && let Some(page) = self.next.take()
        {
            self.turn(page);
        }
        wish
    }

    fn words(
        &self,
        page: &Page,
        buttons: &[Shown],
        part: &dyn Fn(usize) -> (f32, f32),
    ) -> Vec<Words> {
        let mut out = Vec::new();
        let mut put = |font, text: &str, x: f32, y: f32, i: usize| {
            let (alpha, down) = part(i);
            if !text.is_empty() && alpha > 0.0 {
                out.push(Words {
                    font,
                    text: text.into(),
                    at: [x, y + down],
                    alpha,
                });
            }
        };
        let tall = (self.measure)(Font::Text, &page.text)[1];
        let text = HORIZON - 40.0 - tall;
        let title = (self.measure)(Font::Title, &page.title)[1];
        put(Font::Title, &page.title, LEFT - 2.0, text - 14.0 - title, 0);
        put(Font::Text, &page.text, LEFT, text, 1);
        if let Some(last) = buttons.last() {
            let [x, y, w, h] = last.at;
            put(Font::Note, &page.note, x + w + 20.0, y + h / 2.0 - 10.0, 3);
        }
        out
    }

    fn buttons(all: &[Shown], (alpha, down): (f32, f32), focus: Option<Act>) -> Vec<Button> {
        all.iter()
            .map(|b| Button {
                kind: b.kind,
                label: b.label.clone(),
                at: [b.at[0], b.at[1] + down, b.at[2], b.at[3]],
                alpha,
                warm: b.warm,
                press: b.press,
                focus: focus == Some(b.act),
            })
            .collect()
    }

    pub fn view(&self, scale: f32, hand: Hand) -> View {
        let far = if self.still { 0.0 } else { 14.0 };
        let arriving = |i: usize| {
            let t = ease((self.age - i as f32 * BEAT) / ARRIVE);
            (t, (1.0 - t) * far)
        };
        let mut words = self.words(&self.page, &self.shown, &arriving);
        let mut buttons = Self::buttons(&self.shown, arriving(2), hand.focus);
        if let Some((page, old, age)) = &self.leaving {
            let t = ease(age / LEAVE);
            let leaving = (1.0 - t, -t * far * 0.55);
            words.extend(self.words(page, old, &|_| leaving));
            buttons.extend(Self::buttons(old, leaving, None));
        }
        let busy = self.busy();
        for mut b in Self::buttons(&self.caption, (1.0, 0.0), hand.focus) {
            if busy && b.kind == Kind::Close {
                b.alpha = 0.35;
                b.warm = 0.0;
            }
            buttons.push(b);
        }
        let across = WIDTH + 60.0;
        let wander = (self.time * 0.55).sin() * 0.5 + 0.5;
        View {
            scale,
            time: self.time,
            wind: self.wind,
            dawn: self.dawn,
            dark_windows: self.dark_windows,
            light: [self.lit * across, self.glow, wander * WIDTH, self.lone],
            rings: self.rings,
            day: self.day,
            mark: [LEFT, 40.0, 64.0],
            words,
            buttons,
        }
    }

    /// For pictures and tests: as if it were installing, without doing so.
    #[cfg(any(test, feature = "pictures"))]
    pub fn pretend(&mut self, what: &str) {
        let state = |done, fetching, end| {
            Arc::new(Mutex::new(State {
                done,
                fetching,
                end,
            }))
        };
        let state = match what {
            "working" => state(0.62, false, None),
            "fetching" => state(0.12, true, None),
            "failed" => state(0.4, false, Some(Err(PRETEXT.into()))),
            "dawn" => state(1.0, false, Some(Ok("nagi.exe".into()))),
            _ => return,
        };
        self.touch([140.0, HORIZON + 62.0], 1.5);
        self.go(Stage::Working(state));
        self.turn(Page {
            title: "The wind drops".into(),
            text: "Nagi is settling in on this computer.".into(),
            ..Default::default()
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(still: bool) -> App {
        App::new(
            None,
            false,
            still,
            Box::new(|_, text| [text.len() as f32 * 7.0, 25.0]),
        )
    }
    /// What it wished for in so many seconds, with Nagi's window there or not.
    fn run(app: &mut App, seconds: f32, there: bool) -> Vec<Wish> {
        (0..(seconds * 60.0) as u32)
            .filter_map(|_| app.step(1.0 / 60.0, Hand::default(), &|_| there))
            .collect()
    }
    fn acts(app: &App) -> Vec<Act> {
        app.controls().map(|(act, _, _)| act).collect()
    }

    #[test]
    fn the_wind_drops_and_nagi_opens_at_dawn() {
        for still in [false, true] {
            let mut app = app(still);
            assert_eq!(acts(&app), [Act::Install, Act::Minimise, Act::Close]);
            assert!(run(&mut app, 3.0, false).is_empty());
            let night = app.view(1.0, Hand::default());
            assert!(night.dawn == 0.0 && (night.wind > 0.5) != still);

            app.pretend("dawn");
            assert_eq!(acts(&app), [Act::Minimise]);
            assert!(app.act(Act::Close).is_none(), "it stays while it installs");
            // Nagi is opened once, and this window waits for it.
            let wishes = run(&mut app, 7.0, false);
            assert!(matches!(&wishes[..], [Wish::Open(_)]));
            let dawn = app.view(1.0, Hand::default());
            assert!(dawn.dawn == 1.0 && dawn.wind < 0.05 && dawn.day > 0.95);
            assert_eq!(app.page.title, "Still water");

            // Then it fades away into it.
            let faded = run(&mut app, 2.0, true);
            let seen: Vec<_> = faded
                .iter()
                .map(|w| match w {
                    Wish::Fade(seen) => *seen,
                    _ => panic!("only fading"),
                })
                .collect();
            assert!(seen.is_sorted_by(|a, b| a >= b));
            assert_eq!(seen.last(), Some(&0.0));
        }
    }

    #[test]
    fn it_does_not_wait_forever_for_a_window() {
        let mut app = app(false);
        app.pretend("dawn");
        let wishes = run(&mut app, 30.0, false);
        assert!(matches!(wishes.last(), Some(Wish::Close)));
    }

    #[test]
    fn a_failure_says_why_and_can_be_tried_again() {
        let mut app = app(false);
        app.pretend("failed");
        run(&mut app, 3.0, false);
        assert!(app.spoken().contains("number 2"));
        let all = [Act::Install, Act::Website, Act::Minimise, Act::Close];
        assert_eq!(acts(&app), all);
        assert!(
            app.view(1.0, Hand::default()).light[1] < 0.01,
            "the line is gone"
        );
    }

    #[test]
    fn a_long_wait_says_what_it_is_for() {
        let mut app = app(false);
        app.pretend("fetching");
        run(&mut app, 3.0, false);
        assert!(app.spoken().contains("WebView2"));
        let light = app.view(1.0, Hand::default()).light;
        assert!(
            light[3] > 0.9 && light[1] < 0.1,
            "a gleam, and no measure of how far"
        );
    }

    #[test]
    fn an_older_nagi_is_updated() {
        let old = Here {
            version: "0.1.0".into(),
            program: "nagi.exe".into(),
        };
        let measure = Box::new(|_, _: &str| [50.0, 25.0]);
        let app = App::new(Some(old), false, false, measure);
        assert!(app.spoken().contains("From 0.1.0 to"));
        assert_eq!(app.controls().next().unwrap().1, "Update Nagi");
    }
}
