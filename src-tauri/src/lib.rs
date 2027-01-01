//! Nagi's native core. See docs/ARCHITECTURE.md for the trust boundaries.
pub mod agent;
pub mod apps;
pub mod bring;
pub mod browser;
pub mod calendar;
#[cfg(feature = "cef")]
mod cef;
pub mod checkpoint;
pub mod commits;
mod dictation;
pub mod downloads;
mod engine;
pub mod error;
pub mod files;
pub mod find;
pub mod findings;
pub mod frame;
pub mod git;
pub mod history;
pub mod job;
pub mod keys;
pub mod menu;
pub mod newtab;
pub mod notes;
pub mod notices;
pub mod openers;
pub mod passwords;
pub mod prefs;
pub mod preview;
pub mod pulls;
pub mod recover;
pub mod research;
pub mod scripts;
pub mod shield;
pub mod site;
mod spaces;
pub mod store;
mod t3;
pub mod terminal;
pub mod themes;
pub mod update;
pub mod uploads;
mod users;
mod windowing;
pub mod workspace;
pub mod worktree;

use engine::Engine;
use std::{
    sync::{LazyLock, Mutex, MutexGuard},
    time::{Duration, Instant},
};
use store::Store;
use tauri::{
    ipc::Invoke, webview::ScrollBarStyle, window::WindowBuilder, AppHandle, Emitter,
    LogicalPosition, Manager, State, WebviewUrl, Window, WindowEvent,
};

pub const MAIN_WINDOW: &str = "main";
/// The main window's interface. Only interfaces may call native commands: pages have other
/// labels, as `windowing::is_ui` says.
pub const UI_WEBVIEW: &str = "ui";

/// Second line of defence behind Tauri's capability check: commands from any
/// webview except the trusted UI are refused before they are dispatched.
fn guarded(
    handler: impl Fn(Invoke<Engine>) -> bool + Send + Sync + 'static,
) -> impl Fn(Invoke<Engine>) -> bool + Send + Sync + 'static {
    move |invoke| {
        if !windowing::is_ui(invoke.message.webview_ref().label()) {
            invoke.resolver.reject("forbidden");
            return true;
        }
        handler(invoke)
    }
}

/// How long the interface gets to save before Nagi closes regardless.
const CLOSE_LIMIT: Duration = Duration::from_secs(4);
/// One that says it is saving still has the words, and asks the person itself if that takes long.
const SAVE_LIMIT: Duration = Duration::from_secs(30);

#[derive(Default)]
struct Close {
    /// How often the window was asked to close.
    attempt: u32,
    under_way: bool,
    /// The interface has heard of it, and saves.
    saving: bool,
}

#[derive(Default)]
struct Closing(Mutex<Close>);

impl Closing {
    fn lock(&self) -> MutexGuard<'_, Close> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
    /// The number of this attempt. None if one is under way.
    fn begin(&self) -> Option<u32> {
        let mut now = self.lock();
        if now.under_way {
            return None;
        }
        *now = Close {
            attempt: now.attempt.wrapping_add(1),
            under_way: true,
            saving: false,
        };
        Some(now.attempt)
    }
    fn stay(&self) {
        self.lock().under_way = false;
    }
    fn finish(&self, attempt: u32) -> bool {
        let mut now = self.lock();
        if !now.under_way || now.attempt != attempt {
            return false;
        }
        now.under_way = false;
        true
    }
    fn still(&self, attempt: u32) -> bool {
        let now = self.lock();
        now.under_way && now.attempt == attempt
    }
    fn saving(&self, attempt: u32) -> bool {
        self.still(attempt) && self.lock().saving
    }
}

static STARTED: LazyLock<Instant> = LazyLock::new(Instant::now);

/// The interface is drawn, and its window can be seen. NAGI_READY_FILE lets the measuring
/// script know.
#[tauri::command]
fn app_ready(app: AppHandle, window: Window, webview: tauri::Webview) {
    // Under CEF the child webview finishes initializing asynchronously after `frame::install`
    // changes the client rect, which can leave it stuck at the pre-frame size on small screens.
    #[cfg(feature = "cef")]
    if let Ok(size) = window.inner_size() {
        let _ = webview.set_bounds(tauri::Rect {
            position: tauri::PhysicalPosition::new(0, 0).into(),
            size: size.into(),
        });
    }
    #[cfg(not(feature = "cef"))]
    let _ = webview;
    frame::reveal(&window);
    windowing::drawn(&window);
    if window.label() != MAIN_WINDOW {
        return;
    }
    users::ready(&app);
    #[cfg(feature = "cef")]
    if crate::cef::migrate::has_pending() {
        let app = app.clone();
        std::thread::spawn(move || crate::cef::migrate::apply_if_pending(&app));
    }
    if let Some(file) = std::env::var_os("NAGI_READY_FILE") {
        let _ = std::fs::write(file, STARTED.elapsed().as_millis().to_string());
    }
}

/// Matches the title bar and pages to the interface. Colours are 0xRRGGBB.
#[tauri::command(async)]
fn app_appearance(app: AppHandle, window: Window, dark: bool, bar: u32, ink: u32) {
    browser::set_dark(&app, dark);
    apps::follow_theme(&app);
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        use windows::Win32::{Foundation::HWND, Graphics::Dwm::*};
        for (what, rgb) in [(DWMWA_CAPTION_COLOR, bar), (DWMWA_TEXT_COLOR, ink)] {
            let bgr = (rgb & 0xff) << 16 | rgb & 0xff00 | rgb >> 16 & 0xff;
            // Windows 10 has no such setting and keeps its own colours.
            let _ =
                unsafe { DwmSetWindowAttribute(HWND(hwnd.0), what, (&raw const bgr).cast(), 4) };
        }
    }
}

/// The last things to write down and tidy, however Nagi closes.
fn leave(app: &AppHandle) {
    #[cfg(feature = "cef")]
    crate::cef::closing();
    #[cfg(feature = "cef")]
    for window in app.windows().values() {
        let _ = window.hide();
    }
    #[cfg(feature = "cef")]
    crate::cef::keep_cookies(app);
    apps::note_windows(app);
    browser::save_open(app);
    shield::tally::write_now(app);
    site::clear_on_close_if_enabled(app);
    browser::close_profile_host(app);
}

/// What ends with Nagi itself: downloads, pages, agents, previews and terminals.
fn shut(app: &AppHandle) {
    site::shutdown(app);
    downloads::shutdown(app);
    browser::close_profile_host(app);
    app.state::<browser::Browser>().shutdown();
    if let Some(agents) = app.try_state::<agent::Agents>() {
        agents.close(&app.state::<Store>());
    }
    if let Some(previews) = app.try_state::<preview::Previews>() {
        previews.stop_all();
    }
    app.state::<terminal::Terminals>().close_all();
    t3::close(app);
    app.state::<agent::setup::ProviderSetups>().close_all();
}

/// Called by the interface once everything is saved.
#[tauri::command(async)]
fn app_quit(app: AppHandle) {
    // Disarm the watchdog before saving. Chromium may still be draining when it fires.
    app.state::<Closing>().stay();
    leave(&app);
    app.exit(0);
}

/// Closes Nagi as `app_quit` does and starts it again, for settings that are only
/// read at a start. Call only after everything is saved.
#[tauri::command(async)]
fn app_restart(app: AppHandle) {
    users::stay(&app);
    start_again(app);
}

fn start_again(app: AppHandle) -> ! {
    leave(&app);
    engine::start_again(&app)
}

/// The interface has heard that Nagi is to close, and saves.
#[tauri::command]
fn app_saving(closing: State<'_, Closing>) {
    closing.lock().saving = true;
}

/// Something needs an answer first. The window closes when it is asked to again.
#[tauri::command]
fn app_stay(closing: State<'_, Closing>) {
    closing.stay();
}

/// What every one of Nagi's interfaces gets before it opens its page. Chromium's get it before
/// they exist, in `cef/ui.rs`.
#[cfg(feature = "cef")]
fn prepare_interface(_: &AppHandle, _: &tauri::Webview) -> tauri::Result<()> {
    Ok(())
}
#[cfg(not(feature = "cef"))]
fn prepare_interface(app: &AppHandle, ui: &tauri::Webview) -> tauri::Result<()> {
    if browser::smart_screen_active(app) {
        browser::disable_ui_reputation_check(ui);
    }
    recover::watch(ui)?;
    notices::allow(ui)?;
    menu::watch_interface(ui)
}

/// What Nagi's program does for a Nagi that runs, or for an agent of it, without a window. Says
/// whether this start was for such a thing.
pub fn side_job() -> bool {
    // A sign-in took this for the browser. The link goes to the Nagi that waits for it.
    if agent::signin::hand_over() {
        return true;
    }
    match std::env::args().nth(1).as_deref() {
        Some(agent::approval::FLAG) => agent::approval::run_bridge(),
        Some(findings::FLAG) => findings::run_bridge(),
        Some(browser::pdf::FLAG) => browser::pdf::run_reader(),
        _ => return false,
    }
    true
}

/// How many commands can be at work at once.
const AT_WORK: usize = 32;

/// Most commands wait for something: a page that loads, a picture of one, Git, another program.
/// Each holds a thread for that long, and there are only as many as the PC has processors unless
/// more are asked for. A few slow ones at once then held up all the others, such as the one that
/// takes a page away when the mode changes.
fn make_room() {
    let made = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(AT_WORK)
        .thread_name("nagi-command")
        .enable_all()
        .build();
    if let Ok(runtime) = made {
        // It is there for as long as Nagi runs.
        tauri::async_runtime::set(Box::leak(Box::new(runtime)).handle().clone());
    }
}

pub fn run() {
    LazyLock::force(&STARTED);
    make_room();
    let mut builder = engine::builder().manage(users::Links::new());
    // A run with its own data folder is a separate copy, such as a test.
    if std::env::var_os("NAGI_DATA_DIR").is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if let Some(w) = app.get_window(MAIN_WINDOW) {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            app.state::<users::Links>()
                .receive(app, prefs::parse_launch_urls(&args));
        }));
    }
    builder
        .plugin(FileDialogs(tauri_plugin_dialog::init()))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(browser::Browser::default())
        .manage(windowing::Windowing::default())
        .manage(keys::Forwarded::default())
        .manage(apps::SideApps::default())
        .manage(terminal::Terminals::default())
        .manage(agent::setup::ProviderSetups::default())
        .invoke_handler(guarded(tauri::generate_handler![
            app_ready,
            users::user_change,
            app_quit,
            app_stay,
            app_saving,
            app_appearance,
            dictation::dictation_model,
            dictation::dictation_download,
            dictation::dictation_cancel,
            dictation::dictation_delete,
            dictation::dictation_text,
            update::update_status,
            update::update_check,
            update::update_fetch,
            update::update_install,
            store::storage_recovery,
            workspace::workspace_list,
            workspace::workspace_open_folder,
            workspace::workspace_create_sample,
            workspace::workspace_touch,
            workspace::workspace_set_trusted,
            workspace::workspace_forget,
            workspace::workspace_browsing,
            spaces::space_list,
            spaces::space_open,
            spaces::space_save,
            spaces::space_order,
            spaces::space_put,
            spaces::space_archive,
            spaces::space_remove,
            spaces::space_restore,
            spaces::space_erase,
            spaces::space_project_save,
            spaces::space_project_fold,
            spaces::space_project_order,
            spaces::space_project_archive,
            workspace::session_load,
            workspace::session_save,
            workspace::settings_load,
            workspace::settings_save,
            browser::tab_list,
            browser::tab_places,
            browser::tab_move,
            browser::tab_group_move,
            browser::tab_create,
            browser::tab_close,
            browser::tab_reopen,
            browser::tab_reorder,
            browser::tab_set_pinned,
            browser::tab_set_sound,
            browser::tab_media,
            browser::tab_media_act,
            browser::tab_group_list,
            browser::tab_group_create,
            browser::tab_group_save,
            browser::tab_group_remove,
            browser::bookmark_list,
            browser::bookmark_add,
            browser::bookmark_remove,
            browser::bookmark_remove_many,
            browser::browser_show,
            browser::browser_set_bounds,
            browser::browser_hide,
            browser::browser_hide_all,
            browser::browser_snapshot,
            browser::browser_keepsake,
            browser::browser_prepare,
            browser::browser_navigate,
            browser::browser_back,
            browser::browser_forward,
            browser::browser_reload,
            browser::outside::browser_open_outside,
            browser::trail::browser_trail,
            browser::trust::browser_go_anyway,
            browser::trust::browser_site,
            browser::trust::browser_clear_site,
            browser::trail::browser_go_to,
            browser::trail::browser_tool,
            browser::browser_stop,
            browser::browser_focus,
            browser::browser_focus_ui,
            browser::browser_capture_selection,
            browser::browser_read,
            browser::browser_reveal,
            browser::lookup_search,
            browser::lookup_read,
            research::handoff_save,
            research::handoff_list,
            findings::research_asked,
            files::file_list,
            files::file_read,
            files::file_read_image,
            files::file_write,
            files::file_create,
            files::file_rename,
            files::file_delete,
            find::files_find,
            find::files_search,
            openers::work_apps,
            openers::work_open_in,
            git::git_status,
            git::git_diff,
            commits::work_state,
            commits::work_diff,
            commits::git_branches,
            commits::git_switch,
            commits::git_log,
            commits::git_write_message,
            commits::git_commit,
            commits::git_push,
            commits::git_pull,
            commits::git_create_pull_request,
            worktree::worktree_list,
            worktree::worktree_remove,
            terminal::terminal_open,
            terminal::terminal_list,
            terminal::terminal_adopt,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_close,
            scripts::script_list,
            scripts::script_save,
            preview::preview_start,
            preview::preview_changed,
            preview::preview_stop,
            agent::place::thread_set_place,
            agent::session::run_steer,
            agent::queue::queue_add,
            agent::queue::queue_remove,
            agent::queue::queue_list,
            agent::queue::queue_hold,
            agent::queue::queue_send_now,
            agent::queue::queue_edit,
            agent::schedule::choices::run_choose,
            uploads::upload_keep,
            uploads::upload_show,
            agent::quick::thread_retitle,
            agent::limits::usage_limits,
            agent::usage::usage_counts,
            agent::timed::task_list,
            agent::timed::task_save,
            agent::timed::task_pause,
            agent::timed::task_run,
            agent::timed::task_skip,
            agent::timed::task_delete,
            agent::tools::tools_list,
            agent::tools::tools_save,
            agent::tools::tools_use,
            agent::tools::tools_remove,
            agent::tools::tools_test,
            agent::found::tools_found,
            agent::history::thread_fork,
            agent::history::thread_rewind,
            agent::thread_list,
            agent::thread_find,
            agent::thread_create,
            agent::thread_set_origin,
            agent::thread_copy,
            agent::thread_open,
            agent::thread_rename,
            agent::thread_save_draft,
            agent::thread_delete,
            agent::thread_move,
            agent::agent_providers,
            agent::setup::provider_setup_start,
            agent::setup::provider_setup_write,
            agent::setup::provider_setup_resize,
            agent::setup::provider_setup_cancel,
            agent::setup::provider_setup_page,
            agent::run_rules,
            agent::run_prompt,
            agent::ask_start,
            agent::prompts::agent_prompts,
            agent::agent_start,
            agent::agent_delegate,
            agent::agent_cancel,
            agent::agent_respond,
            agent::agent_permission,
            agent::agent_questions,
            agent::agent_proposal,
            agent::agent_accept,
            agent::agent_reject,
            agent::run_set_outcome,
            agent::rail::rail_load,
            agent::rail::thread_mark,
            agent::rail::thread_snooze,
            agent::rail::thread_reorder,
            agent::rail::thread_set_auto_settle,
            agent::rail::project_fold,
            agent::rail::project_set_logo,
            agent::rail::project_set_icon,
            agent::rail::project_set_settings,
            agent::rail::project_create,
            agent::rail::project_new,
            agent::rail::project_clone,
            agent::rail::github_repos,
            agent::groups::thread_group_create,
            agent::groups::thread_group_update,
            agent::groups::thread_group_delete,
            agent::groups::thread_set_group,
            notes::notebook_list,
            notes::notebook_create,
            notes::notebook_update,
            notes::notebook_delete,
            notes::notebook_restore,
            notes::notebook_previews,
            notes::notebook_set_favorite,
            notes::notebook_set_pinned,
            notes::notebook_set_hidden_from_ai,
            notes::ai_unseen,
            notes::ai_check,
            notes::notebook_set_archived,
            notes::notebook_reorder,
            notes::notebook_transfer,
            notes::note_list,
            notes::note_search,
            notes::note_create,
            notes::note_update,
            notes::note_remove_source,
            notes::note_move,
            notes::note_delete,
            notes::note_restore,
            notes::note_export,
            notes::note_import,
            notes::note_cards,
            notes::note_mentions,
            notes::note_set_prop,
            notes::note_set_template,
            notes::note_daily,
            notes::notebook_set_fields,
            notes::notebook_set_arrangement,
            notes::sticky_list,
            notes::sticky_create,
            notes::sticky_look,
            notes::sticky_to_notebook,
            prefs::app_startup,
            history::history_list,
            history::history_suggest,
            history::history_delete,
            history::history_delete_range,
            site::browsing_data_clear,
            site::privacy_tracking_get,
            site::privacy_tracking_set,
            shield::shield_status,
            shield::shield_page,
            shield::shield_report,
            shield::shield_set_on,
            shield::shield_set_site,
            shield::shield_set_custom,
            shield::shield_update,
            site::permissions_list,
            site::permissions_set,
            site::permission_respond,
            downloads::downloads_list,
            downloads::downloads_default_dir,
            downloads::download_pause,
            downloads::download_resume,
            downloads::download_cancel,
            downloads::download_open,
            downloads::download_show,
            downloads::download_remove,
            site::default_browser_status,
            site::default_browser_register,
            site::default_browser_unregister,
            site::default_browser_open_settings,
            themes::theme_import,
            themes::theme_export,
            // Settings.
            app_restart,
            // Nagi's other windows, and what is carried between them.
            windowing::incognito::incognito_open,
            windowing::incognito::incognito_start,
            browser::incognito::incognito_page,
            windowing::window_about,
            windowing::window_list,
            windowing::window_name,
            windowing::window_bars,
            windowing::window_open,
            windowing::window_leave,
            windowing::window_saving,
            windowing::windows_home,
            windowing::window_bring_back,
            windowing::window_hand,
            windowing::window_pages,
            windowing::window_send_home,
            windowing::carry_begin,
            windowing::carry_picture,
            windowing::carry_move,
            windowing::carry_cancel,
            windowing::carry_pointer,
            windowing::carry_drop,
            keys::keys_forward,
            // The right click.
            menu::menu_done,
            newtab::newtab_locale,
            newtab::newtab_closed,
            newtab::newtab_list_read,
            newtab::newtab_list_write,
            newtab::newtab_picture_save,
            newtab::newtab_picture_read,
            newtab::newtab_picture_prune,
            newtab::newtab_places,
            newtab::newtab_weather,
            calendar::calendar_list,
            calendar::calendar_events,
            calendar::calendar_refresh,
            calendar::calendar_add,
            calendar::calendar_look,
            calendar::calendar_show,
            calendar::calendar_remove,
            notes::covers::notebook_picture,
            notes::covers::notebook_set_picture,
            research::research_list,
            research::research_create,
            research::research_update,
            research::research_open,
            research::research_set_thread,
            research::research_notebook,
            research::research_delete,
            research::research_restore,
            research::research_set_favorite,
            research::research_draft,
            research::research_save_draft,
            research::research_folder_list,
            research::research_folder_create,
            research::research_folder_rename,
            research::research_folder_delete,
            research::research_folder_restore,
            research::research_source_list,
            research::research_source_add,
            research::research_source_set_text,
            research::research_source_text,
            research::research_source_update,
            research::research_source_move,
            research::research_source_delete,
            research::research_source_restore,
            research::research_source_search,
            research::research_highlight_list,
            research::research_highlight_add,
            research::research_highlight_update,
            research::research_highlight_delete,
            research::research_highlight_restore,
            // The window's frame.
            frame::frame_buttons,
            frame::frame_state,
            frame::frame_seen,
            frame::frame_action,
            frame::frame_menu,
            frame::frame_drag,
            frame::frame_fullscreen,
            frame::frame_end_page_fullscreen,
            frame::frame_corners,
            frame::frame_hole,
            frame::frame_under,
            frame::frame_painted,
            frame::frame_pointer,
            // The application rail.
            apps::apps_sync,
            apps::apps_open,
            apps::apps_bounds,
            apps::apps_hide,
            apps::apps_snapshot,
            apps::apps_reload,
            apps::apps_back,
            apps::apps_forward,
            apps::apps_focus,
            apps::apps_pop_out,
            apps::apps_pop_in,
            apps::apps_notification_clicked,
            // Finding on a page, its size, and notices.
            browser::browser_zoom,
            browser::browser_find,
            browser::browser_find_next,
            browser::browser_find_end,
            notices::app_to_front,
            // Passwords, and what is brought over from another browser.
            passwords::passwords_status,
            passwords::passwords_retry,
            passwords::passwords_open,
            passwords::passwords_place,
            passwords::passwords_close,
            passwords::passwords_prepare,
            passwords::passwords_wake,
            passwords::passwords_forget,
            bring::bring_sources,
            bring::bring_take,
            bring::bring_file,
            bring::vaults::bring_vaults,
            bring::t3::bring_t3_here,
            bring::t3::bring_t3_look,
            bring::t3::bring_t3_take,
            // Build.
            t3::t3_here,
            t3::t3_status,
            t3::t3_ensure,
            t3::t3_project,
            t3::t3_start,
            t3::t3_stop,
            t3::t3_add,
            t3::t3_answer,
            t3::t3_threads,
            t3::t3_go,
            t3::t3_assistant,
            t3::t3_page,
            t3::t3_show,
            t3::t3_bounds,
            t3::t3_hide,
            t3::t3_sidebar,
            t3::t3_peek,
            t3::t3_snapshot,
            t3::t3_keepsake,
            t3::t3_reload,
            t3::t3_focus,
            t3::t3_look,
            t3::t3_settings,
            t3::t3_ready,
        ]))
        .setup(|app| {
            // NAGI_DATA_DIR lets tests and demos run without touching real data.
            let data: std::path::PathBuf = match std::env::var_os("NAGI_DATA_DIR") {
                Some(dir) => dir.into(),
                None => app.path().app_local_data_dir()?,
            };
            // One speech model serves every user.
            app.manage(dictation::Speech::new(&data));
            let (users, data) = engine::users(data)?;
            app.manage(users);
            app.manage(newtab::NewTabData::new(&data));
            app.manage(agent::known::Known::new(&data));
            app.manage(calendar::Calendars::new(&data));
            windowing::incognito::discard_old(&data);
            if std::env::var_os("NAGI_DATA_DIR").is_none() {
                site::migrate_legacy_registration();
            }
            let store = Store::open(&data.join("nagi.db"))?;
            checkpoint::remember_data(data.clone());
            agent::recover(&store)?;
            downloads::recover(&store)?;
            // Read preferences before any webview exists so hardware acceleration takes effect.
            let initial_prefs = prefs::Prefs::load(&store);
            let _ = history::expire(&store, initial_prefs.privacy.history_days);
            let _ = research::stop_unfinished(&store);
            let launch_urls = users::launch_urls();
            let existing_env = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").ok();
            let ui_browser_args = prefs::ui_browser_args(
                initial_prefs.performance.hardware_acceleration,
                initial_prefs.privacy.smart_screen,
                existing_env.as_deref(),
            );
            let prefs_state =
                prefs::PrefsState::new(initial_prefs, launch_urls, existing_env.as_deref());
            if let (Some(_), Some(args)) = (&existing_env, prefs_state.pages_browser_args()) {
                // Keep test/user env flags while honoring GPU and SmartScreen startup choices.
                std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", args);
            }
            let keeper = prefs_state.get().privacy.passwords;
            app.manage(prefs_state);
            app.manage(preview::Previews::remembered(&data));
            let agents = agent::Agents::new(
                app.state::<preview::Previews>().inner().clone(),
                agent::tell_interface(app.handle().clone()),
            );
            agents.follow(&workspace::preferences(&store)?);
            let shield = shield::Shield::open(&data);
            shield::load_prefs(&store, &shield);
            app.manage(store);
            app.manage(agents);
            app.manage(shield);
            findings::start(app.handle())?;
            app.manage(t3::Server::default());
            app.manage(t3::View::default());
            t3::prepare_ahead(app.handle());
            shield::start(app.handle().clone());
            agent::timed::follow(app.handle().clone());
            app.manage(passwords::Passwords::default());
            passwords::follow(app.handle(), keeper);

            browser::start(app.handle().clone());
            uploads::tidy_later(app.handle().clone());
            spaces::sweep(app.handle().clone());
            let window = WindowBuilder::new(app, MAIN_WINDOW)
                .title("nagi")
                .inner_size(1280.0, 800.0)
                .min_inner_size(520.0, 420.0)
                .visible(false)
                .build()?;
            frame::open_unseen(&window, std::time::Duration::from_secs(6))?;
            app.manage(Closing::default());
            app.manage(update::Updates::default());
            let app_handle = app.handle().clone();
            window.on_window_event(move |event| {
                if let WindowEvent::Moved(_) = event {
                    windowing::moved(&app_handle, MAIN_WINDOW);
                }
                let WindowEvent::CloseRequested { api, .. } = event else {
                    return;
                };
                api.prevent_close();
                let Some(attempt) = app_handle.state::<Closing>().begin() else {
                    return;
                };
                let _ = app_handle.emit_to(UI_WEBVIEW, "app:closing", ());
                let app = app_handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(CLOSE_LIMIT);
                    let end = Instant::now() + SAVE_LIMIT;
                    while app.state::<Closing>().saving(attempt) && Instant::now() < end {
                        std::thread::sleep(Duration::from_millis(50));
                    }
                    if app.state::<Closing>().finish(attempt) {
                        leave(&app);
                        app.exit(0);
                    }
                });
            });
            app.state::<windowing::Windowing>()
                .remember_arguments(ui_browser_args.clone());
            let mut ui_builder =
                engine::WebviewBuilder::new(UI_WEBVIEW, WebviewUrl::App("index.html".into()))
                    .on_navigation(notices::navigation(app.config()))
                    .data_directory(engine::profile(&data, "ui"))
                    .scroll_bar_style(ScrollBarStyle::FluentOverlay)
                    // Tauri's own file-drop handler swallows HTML drag and drop.
                    .disable_drag_drop_handler()
                    .auto_resize();
            if let Some(ref args) = ui_browser_args {
                ui_builder = ui_builder.additional_browser_args(args);
            }
            let ui = engine::add_child(
                &window,
                engine::interface(ui_builder, app.handle(), UI_WEBVIEW),
                LogicalPosition::new(0.0, 0.0),
                // As large as the window came to be, which on a small screen is less than was
                // asked for. It keeps this proportion, and its edges would be cut off for good.
                window.inner_size()?,
            )?;
            app.manage(recover::Recovery::default());
            prepare_interface(app.handle(), &ui)?;
            // After the webview, so that it follows the frame.
            frame::install(&window)?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Nagi could not start")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                shut(app);
                #[cfg(feature = "cef")]
                crate::cef::no_longer_than_this();
            }
        });
}

// Keep the picker commands without injecting the plugin's async confirm and alert
// into every document. Sites need WebView2's synchronous decisions, including in frames.
struct FileDialogs(tauri::plugin::TauriPlugin<engine::Engine>);

impl tauri::plugin::Plugin<engine::Engine> for FileDialogs {
    fn name(&self) -> &'static str {
        self.0.name()
    }

    fn initialize(
        &mut self,
        app: &AppHandle,
        config: serde_json::Value,
    ) -> Result<(), Box<dyn std::error::Error>> {
        self.0.initialize(app, config)
    }

    #[cfg(not(feature = "cef"))]
    fn extend_api(&mut self, invoke: tauri::ipc::Invoke<engine::Engine>) -> bool {
        self.0.extend_api(invoke)
    }

    /// What Tauri 3 calls the same.
    #[cfg(feature = "cef")]
    fn run_invoke_handler(&self, invoke: tauri::ipc::Invoke<engine::Engine>) -> bool {
        self.0.run_invoke_handler(invoke)
    }
}

#[cfg(test)]
mod tests {
    use super::Closing;

    #[test]
    fn closing_can_be_called_off_and_asked_for_again() {
        let closing = Closing::default();
        let first = closing.begin().unwrap();
        assert_eq!(closing.begin(), None, "one at a time");
        closing.stay();
        closing.stay();
        assert!(!closing.finish(first), "its time limit no longer counts");
        let second = closing.begin().unwrap();
        assert!(closing.finish(second) && second != first);
        assert!(!closing.finish(second));
    }
}
