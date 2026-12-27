//! The page an assistant uses while it builds: one for each conversation.
//!
//! It is a page like any other, with a profile that begins empty and is thrown away: none of
//! the person's sign-ins, cookies, history or passwords are in it. It can be watched while it
//! is used. The person can take it over at any moment, by the button or by clicking into it,
//! and from then on the assistant can do nothing with it until they give it back.
use super::{native, *};
use crate::{
    error::Result,
    windowing::{self, tell},
};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock},
};
use uuid::Uuid;
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows_core::{Interface, PWSTR};

mod keys;
mod steps;
pub(crate) use steps::{run, Did, Said, Step, To, Who};

const PREFIX: &str = "agent-";
const FOLDER: &str = "agent-pages";
/// What it is laid out in while nobody watches.
const SIZE: (f64, f64) = (1280., 800.);
const AWAY: LogicalPosition<f64> = LogicalPosition { x: -4000., y: 0. };
/// Each has an engine of its own, which takes its share of the memory.
const MOST: usize = 3;
/// A page that nobody has used or looked at for so long is closed.
const REST: Duration = Duration::from_secs(20 * 60);

/// Tauri's dialogs have taken the place of the engine's own in every page, and answer yes to
/// everything where they are not allowed. `prompt` is still the engine's, and is cancelled and
/// told to the assistant. Printing would lay a window over the person's work.
const QUESTIONS: &str = r"(() => {
  const ask = window.prompt.bind(window);
  window.alert = (said = '') => void ask(said);
  window.confirm = (said = '') => ask(said) !== null;
  window.print = () => {};
})()";

/// The page's name everywhere. Nothing else is named like this.
pub(crate) fn label(thread: &str) -> String {
    format!("{PREFIX}{thread}")
}
fn thread_of(page: &str) -> Option<&str> {
    page.strip_prefix(PREFIX)
        .filter(|t| Uuid::parse_str(t).is_ok())
}

/// What the interface knows of a page.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    pub thread_id: String,
    pub url: String,
    pub title: String,
    pub loading: bool,
    pub error: Option<Value>,
    /// The person has it, and the assistant waits.
    pub held: bool,
    /// What the assistant is doing with it right now.
    pub doing: Option<String>,
}

struct Page {
    folder: Uuid,
    window: String,
    /// The build that used it last.
    run: String,
    shown: Shown,
    on_screen: bool,
    /// Sites that the person has let it open, and the project's own addresses.
    sites: HashSet<String>,
    /// Where it wanted to go and was not let.
    turned_away: Option<String>,
    /// What it wanted to open in another tab.
    aside: Option<String>,
    /// Things that a page tried and that do not happen here.
    refused: Vec<String>,
    /// Nagi's own world in the document that is there now.
    world: Option<i64>,
    used: Instant,
    /// One step at a time.
    turn: Arc<Mutex<()>>,
}

static PAGES: LazyLock<Mutex<HashMap<String, Page>>> = LazyLock::new(Mutex::default);
/// Never held while anything is asked of a page: its answers come on a thread that needs this.
fn pages() -> MutexGuard<'static, HashMap<String, Page>> {
    PAGES.lock().unwrap_or_else(|e| e.into_inner())
}

/// What an address counts as when the person is asked. On this computer every port is another
/// site, and on the web the whole host is one.
pub(crate) fn site(url: &Url) -> String {
    let host = url.host_str().unwrap_or_default().trim_end_matches('.');
    if on_this_computer(url) {
        let port = url.port_or_known_default().unwrap_or(80);
        return format!("localhost:{port}");
    }
    let host = host.strip_prefix("www.").unwrap_or(host);
    match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.into(),
    }
}
pub(crate) fn on_this_computer(url: &Url) -> bool {
    match url.host() {
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        Some(url::Host::Domain(name)) => {
            let name = name.trim_end_matches('.');
            name == "localhost" || name.ends_with(".localhost")
        }
        None => false,
    }
}

/// The window a page of this kind is in, for whoever places pages.
pub(crate) fn window_of_page(page: &str) -> Option<String> {
    let thread = thread_of(page)?;
    pages().get(thread).map(|p| p.window.clone())
}

fn change(app: &AppHandle, thread: &str, how: impl FnOnce(&mut Page)) {
    let news = {
        let mut all = pages();
        let Some(page) = all.get_mut(thread) else {
            return;
        };
        let before = page.shown.clone();
        how(page);
        (page.shown != before).then(|| page.shown.clone())
    };
    if let Some(news) = news {
        tell(app, "agentpage:changed", news);
    }
}

/// Whether the page may go to an address, asked on the window's own thread.
fn may_go(app: &AppHandle, thread: &str, to: &Url) -> bool {
    if to.as_str() == "about:blank" {
        return true;
    }
    let good = web_url(to.as_str()).is_ok();
    let mut fine = false;
    change(app, thread, |p| {
        // Where the person goes themselves is up to them.
        fine = good && (p.shown.held || p.sites.contains(&site(to)));
        if fine {
            p.shown.loading = true;
            p.shown.error = None;
            p.shown.url = to.to_string();
            p.world = None;
        } else {
            p.turned_away = Some(to.to_string());
        }
    });
    fine
}

fn folder(app: &AppHandle, id: Uuid) -> PathBuf {
    let data = &app.state::<Store>().1;
    data.join(FOLDER).join(id.simple().to_string())
}

/// What a crash or a quick exit has left behind.
pub(crate) fn discard_old(data: &Path) {
    let root = data.join(FOLDER);
    let real = |m: std::fs::Metadata| m.is_dir() && !m.file_type().is_symlink();
    if !root.symlink_metadata().is_ok_and(real) {
        return;
    }
    for entry in std::fs::read_dir(root).into_iter().flatten().flatten() {
        let name = entry.file_name();
        let ours = name.to_str().is_some_and(|n| Uuid::parse_str(n).is_ok());
        if ours && entry.file_type().is_ok_and(|t| t.is_dir()) {
            windowing::incognito::discard(entry.path());
        }
    }
}

fn webview(app: &AppHandle, thread: &str) -> Option<Webview> {
    app.get_webview(&label(thread))
}

/// Closes a page and forgets everything it had.
pub(crate) fn close(app: &AppHandle, thread: &str) {
    let gone = pages().remove(thread);
    if let Some(w) = webview(app, thread) {
        crate::frame::drop_corners(app, &label(thread));
        let _ = w.close();
    }
    let Some(page) = gone else { return };
    crate::shield::forget_in(app, &label(thread));
    windowing::incognito::discard(folder(app, page.folder));
    tell(app, "agentpage:closed", json!({ "threadId": thread }));
}

/// Closes the pages of conversations that are gone.
pub(crate) fn tidy(app: &AppHandle) {
    let kept = |thread: &str| {
        let store = app.state::<Store>();
        let there = "SELECT EXISTS(SELECT 1 FROM threads WHERE id = ?1)";
        let found = store.conn().query_row(there, [thread], |r| r.get(0));
        found.unwrap_or(true)
    };
    close_where(app, |thread| !kept(thread));
}

/// Closes those that `gone` is true of, by their conversations.
pub(crate) fn close_where(app: &AppHandle, gone: impl Fn(&str) -> bool) {
    let all: Vec<String> = pages().keys().filter(|t| gone(t)).cloned().collect();
    all.iter().for_each(|thread| close(app, thread));
}

fn working(app: &AppHandle, run: &str) -> bool {
    app.try_state::<crate::agent::Agents>()
        .is_some_and(|a| !a.stopping(run))
}

/// Makes room for one more. A page that is watched or at work stays.
fn make_room(app: &AppHandle) -> Result<()> {
    let mut others: Vec<(Instant, String, String, bool)> = pages()
        .iter()
        .map(|(t, p)| (p.used, t.clone(), p.run.clone(), p.on_screen))
        .collect();
    others.sort();
    let mut over = (others.len() + 1).saturating_sub(MOST);
    for (_, thread, run, on_screen) in others {
        if over == 0 {
            break;
        }
        if !on_screen && !working(app, &run) {
            close(app, &thread);
            over -= 1;
        }
    }
    if over > 0 {
        return Err(AppError::Unavailable(
            "Too many assistants have a page open. Close one of those pages first.".into(),
        ));
    }
    Ok(())
}

fn create(app: &AppHandle, thread: &str, run: &str) -> Result<Webview> {
    make_room(app)?;
    let id = Uuid::new_v4();
    let page = Page {
        folder: id,
        window: MAIN_WINDOW.into(),
        run: run.into(),
        shown: Shown {
            thread_id: thread.into(),
            ..Shown::default()
        },
        on_screen: false,
        sites: HashSet::new(),
        turned_away: None,
        aside: None,
        refused: Vec::new(),
        world: None,
        used: Instant::now(),
        turn: Arc::default(),
    };
    pages().insert(thread.into(), page);
    let made = open_view(app, thread, id);
    if made.is_err() {
        close(app, thread);
    }
    made
}

fn open_view(app: &AppHandle, thread: &str, id: Uuid) -> Result<Webview> {
    let own = || (app.clone(), thread.to_owned());
    let (goes, asks, titled) = (own(), own(), own());
    let name = label(thread);
    let mut builder =
        WebviewBuilder::new(&name, WebviewUrl::External("about:blank".parse().unwrap()))
            .data_directory(folder(app, id))
            .scroll_bar_style(ScrollBarStyle::FluentOverlay)
            .incognito(true)
            .focused(false)
            .on_navigation(move |to| may_go(&goes.0, &goes.1, to))
            .on_new_window(move |to, _| {
                change(&asks.0, &asks.1, |p| p.aside = Some(to.to_string()));
                NewWindowResponse::Deny
            })
            .initialization_script(QUESTIONS)
            .on_document_title_changed(move |_, title| {
                let title: String = title.chars().take(300).collect();
                change(&titled.0, &titled.1, |p| p.shown.title = title);
            });
    if let Some(args) = pages_browser_args(app) {
        builder = builder.additional_browser_args(&args);
    }
    let window = app.get_window(MAIN_WINDOW).ok_or_else(missing)?;
    let w = window.add_child(builder, AWAY, LogicalSize::new(SIZE.0, SIZE.1))?;
    let (tx, rx) = mpsc::channel();
    native::install_lookup(&w, app, name, tx)?;
    install(&w, app, thread)?;
    // Fields behave as if the page had the keyboard, which stays with the person.
    steps::cdp(
        &w,
        "Emulation.setFocusEmulationEnabled",
        json!({"enabled": true}),
    )?;
    // Asked for by a script, this would open a window of Windows over the person's work.
    let _ = steps::cdp(
        &w,
        "Page.setInterceptFileChooserDialog",
        json!({"enabled": true}),
    );
    let (app, thread) = own();
    std::thread::spawn(move || follow(app, thread, id, rx));
    Ok(w)
}

/// Hears whether addresses arrive, and closes the page once nobody needs it any more.
fn follow(app: AppHandle, thread: String, id: Uuid, rx: mpsc::Receiver<native::Arrived>) {
    let same = |p: &&Page| p.folder == id;
    loop {
        let said = match rx.recv_timeout(Duration::from_secs(60)) {
            Ok(said) => said,
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                // Its window was closed around it.
                if pages().get(&thread).filter(same).is_some() {
                    close(&app, &thread);
                }
                return;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let idle = match pages().get(&thread).filter(same) {
                    None => return,
                    Some(p) => (p.used.elapsed() > REST && !p.on_screen).then(|| p.run.clone()),
                };
                if idle.is_some_and(|run| !working(&app, &run)) {
                    return close(&app, &thread);
                }
                continue;
            }
        };
        change(&app, &thread, |p| {
            // One that was turned away also ends, and leaves the page before it as it was.
            let stopped = p.turned_away.is_some() && !matches!(said, native::Arrived::Yes);
            if stopped {
                p.shown.loading = false;
                return;
            }
            match said {
                native::Arrived::Yes => p.shown.loading = false,
                native::Arrived::Elsewhere => {}
                native::Arrived::No => {
                    p.shown.loading = false;
                    let message = "Nothing answered at this address, or it broke off.";
                    p.shown.error = Some(json!({"code": "", "message": message}));
                }
            }
        });
    }
}

fn install(w: &Webview, app: &AppHandle, thread: &str) -> Result<()> {
    let (app, thread) = (app.clone(), thread.to_owned());
    native::dispatch(w, move |controller, core| unsafe {
        native::scheme(&core, is_dark(&app))?;
        let own = (app.clone(), thread.clone());
        // The keyboard only comes here when the person clicks into the page.
        controller.add_GotFocus(
            &FocusChangedEventHandler::create(Box::new(move |_, _| {
                change(&own.0, &own.1, |p| p.shown.held = true);
                Ok(())
            })),
            &mut 0,
        )?;
        let own = (app.clone(), thread.clone());
        core.add_SourceChanged(
            &SourceChangedEventHandler::create(Box::new(move |sender, _| {
                if let Some(s) = sender {
                    let mut raw = PWSTR::null();
                    s.Source(&mut raw)?;
                    if let Ok(url) = web_url(&take_pwstr(raw)) {
                        change(&own.0, &own.1, |p| p.shown.url = url.into());
                    }
                }
                Ok(())
            })),
            &mut 0,
        )?;
        let own = (app.clone(), thread.clone());
        core.cast::<ICoreWebView2_4>()?.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(move |_, _| {
                change(&own.0, &own.1, |p| {
                    p.refused
                        .push("The page started a download, which does not happen here.".into());
                });
                Ok(())
            })),
            &mut 0,
        )?;
        core.add_ScriptDialogOpening(
            &ScriptDialogOpeningEventHandler::create(Box::new(move |_, args| {
                if let Some(a) = args {
                    let mut raw = PWSTR::null();
                    a.Message(&mut raw)?;
                    let said: String = take_pwstr(raw).chars().take(300).collect();
                    change(&app, &thread, |p| {
                        p.refused.push(format!(
                            "The page opened a dialog, which was cancelled. It said {}.",
                            json!(said)
                        ));
                    });
                }
                Ok(())
            })),
            &mut 0,
        )
    })
}

/* What the person does with it ---------------------------------------------- */

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PageAction {
    Show {
        bounds: Bounds,
    },
    Hide,
    Snapshot,
    Back,
    Reload,
    /// The assistant stops at once and waits.
    Take,
    GiveBack,
    Close,
}

/// The page of a conversation, if it has one.
#[tauri::command(async)]
pub fn agent_page_state(app: AppHandle, thread_id: String) -> Option<Shown> {
    webview(&app, &thread_id)?;
    pages().get(&thread_id).map(|p| p.shown.clone())
}

#[tauri::command(async)]
pub fn agent_page(window: Window, thread_id: String, action: PageAction) -> Result<Option<String>> {
    let app = window.app_handle();
    let name = label(&thread_id);
    let w = webview(app, &thread_id).ok_or_else(missing)?;
    match action {
        PageAction::Show { bounds } => {
            place(app, &thread_id, &w, &window)?;
            change(app, &thread_id, |p| p.on_screen = true);
            w.set_bounds(bounds.rect()?)?;
            crate::frame::fit_corners(app, &name);
        }
        PageAction::Hide => {
            crate::frame::drop_corners(app, &name);
            w.set_bounds(Rect {
                position: AWAY.into(),
                size: LogicalSize::new(SIZE.0, SIZE.1).into(),
            })?;
            change(app, &thread_id, |p| p.on_screen = false);
            // Another window can close, and the page would go with it.
            if let Some(main) = app.get_window(MAIN_WINDOW) {
                place(app, &thread_id, &w, &main)?;
            }
        }
        PageAction::Snapshot => return native::snapshot(&w),
        PageAction::Back => native::action(&w, native::Action::Back)?,
        PageAction::Reload => w.reload()?,
        PageAction::Take => {
            change(app, &thread_id, |p| {
                p.shown.held = true;
                p.shown.doing = None;
            });
            // The keyboard goes along, also for whoever has no pointer.
            let on_screen = pages().get(&thread_id).is_some_and(|p| p.on_screen);
            if on_screen {
                w.set_focus()?;
            }
        }
        PageAction::GiveBack => change(app, &thread_id, |p| {
            p.shown.held = false;
            // Where the person has left it is a place they let it be.
            if let Ok(url) = web_url(&p.shown.url) {
                p.sites.insert(site(&url));
            }
        }),
        PageAction::Close => close(app, &thread_id),
    }
    Ok(None)
}

fn place(app: &AppHandle, thread: &str, w: &Webview, window: &Window) -> Result<()> {
    let there = pages().get(thread).map(|p| p.window.clone());
    if there.as_deref() != Some(window.label()) {
        crate::apps::move_to(app, w, window)?;
        change(app, thread, |p| p.window = window.label().into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_port_is_a_site_here_and_a_host_on_the_web() {
        let of = |raw: &str| site(&Url::parse(raw).unwrap());
        assert_eq!(of("http://127.0.0.1:5173/a"), "localhost:5173");
        assert_eq!(of("http://[::1]:5173/"), "localhost:5173");
        assert_eq!(of("http://localhost/"), "localhost:80");
        assert_eq!(of("https://www.example.org/a?b"), "example.org");
        assert_eq!(
            of("https://example.org.evil.test/"),
            "example.org.evil.test"
        );
        assert_eq!(of("http://192.168.0.1:8080/"), "192.168.0.1:8080");
        assert_ne!(of("http://localhost.evil.test/"), "localhost:80");
    }

    #[test]
    fn only_a_conversation_names_a_page() {
        let id = Uuid::new_v4().to_string();
        assert_eq!(thread_of(&label(&id)), Some(id.as_str()));
        assert_eq!(thread_of("agent-x"), None);
        assert_eq!(thread_of(&id), None);
    }
}
