//! What a tab plays, for the player in the sidebar. `media.js` says it, in the page and in the
//! frames inside it, so nothing here is more than a page's own word about itself.
use super::*;

pub(super) const MEDIA_JS: &str = include_str!("media.js");
const ANSWER: Duration = Duration::from_millis(800);

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Media {
    playing: bool,
    /// In seconds. `length` is missing for a broadcast.
    at: f64,
    length: Option<f64>,
    title: String,
    artist: String,
    next: bool,
    previous: bool,
    /// It is a video that can float over other windows, and whether it does.
    floats: bool,
    floating: bool,
    /// The project of the tab, which may not be the one on screen.
    #[serde(default, skip_deserializing)]
    workspace_id: String,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum MediaAct {
    Play,
    Pause,
    Next,
    Previous,
    Seek,
    Float,
}
impl MediaAct {
    /// The call for `media.js`. Only names from here and a number ever go into it.
    fn call(self, to: f64) -> String {
        let name = match self {
            Self::Play => "play",
            Self::Pause => "pause",
            Self::Next => "next",
            Self::Previous => "previous",
            Self::Seek => "seek",
            Self::Float => "float",
        };
        let to = if to.is_finite() {
            to.clamp(0., 1e7)
        } else {
            0.
        };
        format!("window.__nagiMedia?.('{name}',{to})")
    }
}

fn line(text: &str) -> String {
    let words: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(200)
        .collect();
    words.trim().to_owned()
}
/// A document's answer, if it plays anything and says so in a form that makes sense.
fn heard(raw: &str) -> Option<Media> {
    if raw.len() > 16 * 1024 {
        return None;
    }
    let said: Media = serde_json::from_str(raw).ok()?;
    let length = said.length.filter(|l| l.is_finite() && *l > 0.);
    Some(Media {
        at: said.at.clamp(0., length.unwrap_or(1e7)),
        length,
        title: line(&said.title),
        artist: line(&said.artist),
        ..said
    })
}
/// Of several documents, the one that plays now, then the one with the most to play.
fn best(all: Vec<(usize, Media)>) -> Option<(usize, Media)> {
    let rank = |m: &Media| (m.playing, m.length.unwrap_or(f64::MAX));
    all.into_iter()
        .reduce(|a, b| if rank(&b.1) > rank(&a.1) { b } else { a })
}

struct Player {
    id: String,
    view: Webview,
    instance: u64,
    workspace_id: String,
}
impl Player {
    fn of(app: &AppHandle, id: String) -> Option<Self> {
        let (instance, workspace_id) = {
            let browser = app.state::<Browser>();
            let pages = browser.pages();
            let page = pages.get(&id)?;
            (page.instance, page.workspace_id.clone())
        };
        Some(Self {
            view: view(app, &id).ok()?,
            id,
            instance,
            workspace_id,
        })
    }
    fn run(&self, js: String, only: Option<usize>) -> Result<Vec<(usize, String)>> {
        native::in_documents(&self.view, &self.id, self.instance, js, only, ANSWER)
    }
    /// What plays, and the number of the document it is in.
    fn now(&self) -> Result<Option<(usize, Media)>> {
        let said = self.run("window.__nagiMedia?.()".to_owned(), None)?;
        // A busy page that has not answered yet does not say that nothing plays.
        if !said.iter().any(|(at, _)| *at == 0) {
            return Err(failed());
        }
        let all = said.iter().filter_map(|(at, raw)| {
            let mut media = heard(raw)?;
            media.workspace_id.clone_from(&self.workspace_id);
            Some((*at, media))
        });
        Ok(best(all.collect()))
    }
}

/// What the tab plays or has paused. Nothing for one that is asleep, closed or silent.
#[tauri::command(async)]
pub fn tab_media(app: AppHandle, id: String) -> Result<Option<Media>> {
    let Some(player) = Player::of(&app, id) else {
        return Ok(None);
    };
    Ok(player.now()?.map(|(_, media)| media))
}

/// A button of the player. Answers with what the tab plays after it.
#[tauri::command(async)]
pub fn tab_media_act(
    app: AppHandle,
    id: String,
    act: MediaAct,
    to: Option<f64>,
) -> Result<Option<Media>> {
    let Some(player) = Player::of(&app, id) else {
        return Ok(None);
    };
    // It may have gone to sleep since it was paused.
    if let Some(page) = app.state::<Browser>().pages().get_mut(&player.id) {
        page.wake(false);
    }
    native::action(&player.view, native::Action::Resume)?;
    // Silence is for the whole tab, and does not wait for anybody to say what plays.
    if act == MediaAct::Pause {
        player.run(act.call(0.), None)?;
        return Ok(player.now()?.map(|(_, media)| media));
    }
    let Some((at, before)) = player.now()? else {
        return Ok(None);
    };
    let call = act.call(to.unwrap_or(0.));
    // Only a press of the person lets a video leave its page, and this is one. The page itself
    // is told so. A frame of another site cannot be, and then stays as it is.
    if act == MediaAct::Float && at == 0 {
        native::pressed(&player.view, &call, ANSWER)?;
    } else {
        player.run(call, Some(at))?;
    }
    // What was asked for takes a moment to be so.
    let end = Instant::now() + ANSWER;
    loop {
        std::thread::sleep(Duration::from_millis(60));
        let now = player.now()?.map(|(_, media)| media);
        let done = now.as_ref().is_none_or(|now| match act {
            MediaAct::Play => now.playing,
            MediaAct::Float => now.floating != before.floating,
            MediaAct::Next | MediaAct::Previous => now.title != before.title,
            MediaAct::Seek | MediaAct::Pause => true,
        });
        if done || Instant::now() > end {
            return Ok(now);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn song(playing: bool, length: Option<f64>) -> Media {
        Media {
            playing,
            at: 1.,
            length,
            title: "Tide".into(),
            artist: String::new(),
            next: false,
            previous: false,
            floats: false,
            floating: false,
            workspace_id: String::new(),
        }
    }

    #[test]
    fn a_page_that_talks_nonsense_plays_nothing() {
        for raw in ["null", "", "3", "{}", r#"{"playing":"yes"}"#] {
            assert_eq!(heard(raw), None, "{raw}");
        }
        let long = serde_json::to_string(&"x".repeat(20_000)).unwrap();
        assert_eq!(heard(&long), None);
    }

    #[test]
    fn what_a_page_says_is_cut_to_size() {
        let title = format!("Tide\\n{}", "a".repeat(290));
        let raw = format!(
            r#"{{"playing":true,"at":90,"length":60,"title":"{title}","artist":" The Tides ","next":true,"previous":false,"floats":false,"floating":false}}"#
        );
        let said = heard(&raw).unwrap();
        assert_eq!((said.at, said.length), (60., Some(60.)));
        assert!(said.title.starts_with("Tide a") && said.title.chars().count() == 200);
        assert_eq!(said.artist, "The Tides");
        assert!(said.next && !said.previous);
    }

    #[test]
    fn what_plays_comes_before_what_is_paused_and_long_before_short() {
        let all = vec![
            (0, song(false, Some(900.))),
            (1, song(true, Some(20.))),
            (2, song(true, Some(200.))),
        ];
        assert_eq!(best(all).unwrap().0, 2);
        assert_eq!(
            best(vec![(0, song(true, Some(20.))), (1, song(true, None))])
                .unwrap()
                .0,
            1
        );
        assert_eq!(best(vec![]), None);
    }

    #[test]
    fn only_a_name_and_a_number_go_into_a_page() {
        assert_eq!(
            MediaAct::Seek.call(12.5),
            "window.__nagiMedia?.('seek',12.5)"
        );
        assert_eq!(
            MediaAct::Play.call(f64::NAN),
            "window.__nagiMedia?.('play',0)"
        );
        assert_eq!(MediaAct::Seek.call(-4.), "window.__nagiMedia?.('seek',0)");
    }
}
