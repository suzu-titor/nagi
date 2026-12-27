//! The right click on Chromium. It hands over Chrome's own menu and waits. The rows Nagi has a
//! use for go to the interface under the names WebView2 gives them, and the choice goes back.
use super::*;
use crate::{
    cef::view,
    windowing::{ui_of, window_of},
};
use std::{cell::RefCell, sync::Arc};
use tauri_runtime_cef::cef::{self, resources::*, sys::cef_id_for_command_id_name, *};

static TOKENS: AtomicU64 = AtomicU64::new(1);
/// Nagi's own rows. Chrome's numbers all lie below.
const OWN: i32 = 1 << 24;

/// Whose page was clicked.
pub(crate) struct Place {
    /// The interface that was clicked itself.
    pub ui: Option<String>,
    /// The tab or app whose page was clicked.
    pub page: Option<String>,
}

type Act = Arc<dyn Fn() + Send + Sync>;

/// A row of Nagi's own. Its name is its label, which is how the interface tells it from others.
#[derive(Clone)]
pub(crate) struct Own {
    pub label: &'static str,
    pub act: Act,
}

pub(crate) trait Clicked: Send + Sync {
    fn app(&self) -> &AppHandle;
    /// None when nothing is to be drawn.
    fn place(&self) -> Option<Place>;
    fn own(&self, _selected: bool) -> Vec<Own> {
        Vec::new()
    }
    /// A link is to be opened beside the page.
    fn open(&self, _url: String) {}
}

struct Waiting {
    token: u64,
    callback: RunContextMenuCallback,
    own: Vec<Own>,
    link: Option<(i32, String)>,
    from: Arc<dyn Clicked>,
}

thread_local! {
    /// The one right click that has not been answered. Only one menu is ever open.
    static WAITING: RefCell<Option<Waiting>> = const { RefCell::new(None) };
}

/// Answers the waiting click. A token keeps a late answer from another menu away.
pub(super) fn finish(token: Option<u64>, command: Option<i32>) {
    let waiting = WAITING
        .with_borrow_mut(|waiting| waiting.take_if(|held| token.is_none_or(|t| t == held.token)));
    let Some(waiting) = waiting else {
        return;
    };
    let own = command.and_then(|c| waiting.own.get(usize::try_from(c.checked_sub(OWN)?).ok()?));
    let link = waiting.link.filter(|(id, _)| Some(*id) == command);
    match command {
        Some(command) if own.is_none() && link.is_none() => {
            waiting.callback.cont(command, EventFlags::default());
        }
        _ => waiting.callback.cancel(),
    }
    if let Some(own) = own {
        (own.act)();
    }
    if let Some((_, url)) = link {
        waiting.from.open(url);
    }
}

wrap_context_menu_handler! {
    pub(crate) struct RightClick {
        clicked: Arc<dyn Clicked>,
    }

    impl ContextMenuHandler {
        fn run_context_menu(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            params: Option<&mut ContextMenuParams>,
            model: Option<&mut MenuModel>,
            callback: Option<&mut RunContextMenuCallback>,
        ) -> std::os::raw::c_int {
            let Some(callback) = callback else { return 1 };
            finish(None, None);
            match (browser, params, model, self.clicked.place()) {
                (Some(browser), Some(params), Some(model), Some(place)) => {
                    ask(&self.clicked, place, browser, params, model, callback);
                }
                _ => callback.cancel(),
            }
            // Chrome draws nothing of its own, whatever happened.
            1
        }
    }
}

/// Chrome's rows that Nagi offers: what WebView2 calls each, and its words where Chrome's
/// differ. The rest lead into parts of Chrome that Nagi does not have.
const ROWS: &[(&std::ffi::CStr, &str, Option<&str>)] = &[
    (IDC_BACK, "back", None),
    (IDC_FORWARD, "forward", None),
    (IDC_RELOAD, "reload", Some("Refresh")),
    (IDC_SAVE_PAGE, "saveAs", Some("Save as")),
    (IDC_PRINT, "print", Some("Print")),
    (
        IDC_CONTENT_CONTEXT_OPENLINKNEWTAB,
        "openLinkInNewWindow",
        None,
    ),
    (IDC_CONTENT_CONTEXT_SAVELINKAS, "saveLinkAs", None),
    (
        IDC_CONTENT_CONTEXT_COPYLINKLOCATION,
        "copyLinkLocation",
        None,
    ),
    (IDC_CONTENT_CONTEXT_SAVEIMAGEAS, "saveImageAs", None),
    (IDC_CONTENT_CONTEXT_COPYIMAGE, "copyImage", None),
    (
        IDC_CONTENT_CONTEXT_COPYIMAGELOCATION,
        "copyImageLocation",
        None,
    ),
    (IDC_CONTENT_CONTEXT_SAVEAVAS, "saveMediaAs", None),
    (
        IDC_CONTENT_CONTEXT_COPYAVLOCATION,
        "copyMediaLocation",
        None,
    ),
    (IDC_CONTENT_CONTEXT_LOOP, "loop", None),
    (IDC_CONTENT_CONTEXT_CONTROLS, "showAllControls", None),
    (IDC_CONTENT_CONTEXT_UNDO, "undo", None),
    (IDC_CONTENT_CONTEXT_REDO, "redo", None),
    (IDC_CONTENT_CONTEXT_CUT, "cut", None),
    (IDC_CONTENT_CONTEXT_COPY, "copy", None),
    (IDC_CONTENT_CONTEXT_PASTE, "paste", None),
    (
        IDC_CONTENT_CONTEXT_PASTE_AND_MATCH_STYLE,
        "pasteAndMatchStyle",
        None,
    ),
    (IDC_CONTENT_CONTEXT_SELECTALL, "selectAll", None),
    (IDC_SPELLCHECK_ADD_TO_DICTIONARY, "addToDictionary", None),
    #[cfg(debug_assertions)]
    (IDC_CONTENT_CONTEXT_INSPECTELEMENT, "inspectElement", None),
];

fn number(name: &std::ffi::CStr) -> i32 {
    unsafe { cef_id_for_command_id_name(name.as_ptr()) }
}

/// The name and words for one of Chrome's rows, if Nagi offers it.
fn known(id: i32) -> Option<(&'static str, Option<&'static str>)> {
    let first = number(IDC_SPELLCHECK_SUGGESTION_0);
    if (first..first + SUGGESTIONS as i32).contains(&id) {
        return Some(("spellcheck", None));
    }
    let row = ROWS.iter().find(|(name, ..)| number(name) == id)?;
    Some((row.1, row.2))
}

fn text(raw: &CefStringUserfree) -> String {
    CefString::from(raw).to_string()
}

fn separator() -> Item {
    Item {
        id: 0,
        name: String::new(),
        label: String::new(),
        shortcut: String::new(),
        kind: "separator",
        enabled: true,
        checked: false,
        children: Vec::new(),
    }
}

fn items(model: &MenuModel) -> Vec<Item> {
    let mut out = Vec::new();
    for at in 0..model.count().min(MOST as usize) {
        let kind = model.type_at(at);
        if kind == MenuItemType::SEPARATOR {
            out.push(separator());
            continue;
        }
        let id = model.command_id_at(at);
        let Some((name, own)) = known(id) else {
            continue;
        };
        let label = own.map_or_else(|| words(&text(&model.label_at(at))), str::to_owned);
        out.push(Item {
            id,
            name: name.into(),
            label,
            shortcut: String::new(),
            kind: match kind {
                MenuItemType::CHECK => "checkbox",
                MenuItemType::RADIO => "radio",
                _ => "command",
            },
            enabled: model.is_enabled_at(at) != 0,
            checked: model.is_checked_at(at) != 0,
            children: Vec::new(),
        });
    }
    out
}

fn ask(
    from: &Arc<dyn Clicked>,
    place: Place,
    browser: &cef::Browser,
    params: &ContextMenuParams,
    model: &MenuModel,
    callback: &RunContextMenuCallback,
) {
    let selection: String = text(&params.selection_text());
    let selection: String = selection.chars().take(SELECTION).collect();
    let link: String = text(&params.link_url());
    let link = Some(link)
        .filter(|link| !link.is_empty())
        .map(|link| link.chars().take(SELECTION).collect::<String>());
    let own = from.own(!selection.trim().is_empty());
    let mut list: Vec<Item> = own
        .iter()
        .enumerate()
        .map(|(n, own)| Item {
            id: OWN + n as i32,
            name: own.label.into(),
            label: own.label.into(),
            kind: "command",
            ..separator()
        })
        .collect();
    list.extend(items(model));
    let token = TOKENS.fetch_add(1, Ordering::Relaxed);
    let mut asked = Asked {
        ui: place.ui,
        token,
        page: place.page,
        items: list,
        x: params.xcoord(),
        y: params.ycoord(),
        editable: params.is_editable() != 0,
        selection,
        link: link.clone(),
        still: None,
    };
    let opens = number(IDC_CONTENT_CONTEXT_OPENLINKNEWTAB);
    WAITING.set(Some(Waiting {
        token,
        callback: callback.clone(),
        own,
        link: link.map(|link| (opens, link)),
        from: from.clone(),
    }));
    let app = from.app().clone();
    if asked.page.is_none() {
        return tell(&app, asked);
    }
    // A still of the page first, so the menu and the page change places at once.
    view::picture(browser, "jpeg", move |still| {
        let current =
            WAITING.with_borrow(|waiting| waiting.as_ref().is_some_and(|w| w.token == token));
        if current {
            asked.still = still;
            tell(&app, asked);
        }
    });
}

fn tell(app: &AppHandle, asked: Asked) {
    let token = asked.token;
    let page = asked.page.as_deref().unwrap_or_default();
    let ui = asked.ui.clone();
    let ui = ui.unwrap_or_else(|| ui_of(&window_of(app, page)));
    if app.emit_to(ui.as_str(), "menu:open", asked).is_err() {
        finish(Some(token), None);
    }
}
