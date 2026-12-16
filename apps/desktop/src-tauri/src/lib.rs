//! Ava desktop backend: Tauri commands the React frontend calls.
// The starter settings are one long `json!` (user_settings.rs).
#![recursion_limit = "256"]

mod agents;
mod ai;
mod annotate;
mod app_icon;
mod aside;
mod asks;
mod assignees;
mod automation_templates;
mod automations;
mod ava_mcp;
mod ava_skills;
mod board;
mod bots;
mod browser;
mod chat;
mod ci;
mod clone;
mod cloudflare;
mod code;
mod commit;
mod companion;
mod complete;
mod copilot;
mod cover;
mod cursor;
mod cursor_usage;
mod dap;
mod dap_adapters;
mod dap_attach;
mod dap_config;
mod dap_task;
mod datasources;
mod delegations;
mod design;
mod discord;
mod docker;
mod editorconfig;
mod events;
mod file_ops;
mod files;
mod folders;
mod forge;
mod format;
mod github;
mod gitlab;
mod gitlab_mr;
mod gitlab_overview;
mod gitlab_profile;
mod gitlab_review;
mod goals;
mod grafana;
mod grafana_proxy;
mod grafana_v2;
mod home_chat;
mod ide;
mod imports;
mod inbox;
mod inline_edit;
mod integrations;
mod isolation;
mod launch;
mod limit_reset;
mod limit_resume;
mod limits;
mod lint;
mod lint_project;
mod logging;
mod lsp;
mod lsp_edits;
mod lsp_servers;
mod macos_permissions;
mod manifest;
mod mcp;
mod mcp_share;
mod memory;
mod memory_graph;
mod memory_import;
mod memory_mcp;
mod metrics;
mod metrics_sql;
mod metrics_vars;
#[cfg(test)]
mod monitoring_stack;
mod opencode;
mod org_chart;
mod pages;
mod popout;
mod prechecks;
mod pricing;
mod profile;
mod projects;
mod properties;
mod pull_pipelines;
mod pull_review;
mod pulls;
mod quota;
mod rail;
mod railway;
mod repo;
mod repo_overview;
mod repos;
mod runs;
mod scm;
mod scm_history;
mod scm_hunks;
mod scripts;
mod session_groups;
mod session_links;
mod sessions;
mod simulator;
mod skills;
mod snippets;
mod sprints;
mod status;
mod store;
mod stt;
mod subagents;
mod sync;
mod tasks;
mod terminal;
mod test_debug;
mod testing;
mod themes;
mod updates;
mod usage;
mod user_settings;
mod watch;
mod watchdog;
mod website;
mod workflow;
mod workforce;
mod wsl;

use tauri::Manager;
#[cfg(target_os = "macos")]
use tauri::menu::{Menu, PredefinedMenuItem, Submenu};

use crate::logging::LogErr;

/// Whether files are unsaved in the page, as it last said.
static UNSAVED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
fn set_unsaved(unsaved: bool) {
    UNSAVED.store(unsaved, std::sync::atomic::Ordering::Relaxed);
}

/// Quits, once the page has dealt with the unsaved files.
#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    UNSAVED.store(false, std::sync::atomic::Ordering::Relaxed);
    app.exit(0);
}

/// With unsaved files, a quit waits: the page is asked (`ava://quit`) and quits with `quit_app` when it may.
/// The commands' handler, on Windows run off the main thread. Tauri runs a command that is not `async` on the main
/// thread, which also draws the window: there every process goes through `wsl.exe` (about 180 ms each, seconds when
/// Defender scans it or the distro starts), and the window turned white, "Not responding". On a Mac a spawn is quick
/// and the main thread keeps the commands that need it.
#[cfg(windows)]
fn off_main_thread<R: tauri::Runtime>(
    handler: impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
    let handler = std::sync::Arc::new(handler);
    move |invoke| {
        let handler = handler.clone();
        let command = invoke.message.command().to_string();
        tauri::async_runtime::spawn_blocking(move || {
            if !handler(invoke) {
                eprintln!("no command {command}");
            }
        });
        true
    }
}

#[cfg(not(windows))]
fn off_main_thread<R: tauri::Runtime>(
    handler: impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
    handler
}

fn hold_quit<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    use tauri::Emitter;
    if !UNSAVED.load(std::sync::atomic::Ordering::Relaxed) {
        return false;
    }
    let _ = app.emit("ava://quit", ());
    true
}

/// The macOS menu bar, without the default Close Window item: ⌘W closes the open file, as in an editor. Edit keeps
/// copy and paste working in the web view. Linux gets none: GTK would show it as a menu bar inside the window.
#[cfg(target_os = "macos")]
fn menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<Menu<R>> {
    let separator = || PredefinedMenuItem::separator(app);
    let app_menu = Submenu::with_items(
        app,
        "AVA Code",
        true,
        &[
            &PredefinedMenuItem::about(app, None, None)?,
            &separator()?,
            &PredefinedMenuItem::services(app, None)?,
            &separator()?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &separator()?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &separator()?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &separator()?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &edit, &window])
}

static WINDOW_MOVES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Saves the window's size and place half a second after it stops moving.
fn save_window_soon(app: tauri::AppHandle) {
    use std::sync::atomic::Ordering;
    let generation = WINDOW_MOVES.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(500));
        if WINDOW_MOVES.load(Ordering::SeqCst) == generation {
            use tauri_plugin_window_state::{AppHandleExt, StateFlags};
            app.save_window_state(StateFlags::all())
                .log_err("could not save the window's state");
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// AVA's own window grounds (`--ava-window` in `packages/theme/themes.css`), light and dark.
const CANVAS_LIGHT: (u8, u8, u8) = (0xf1, 0xf2, 0xf4);
const CANVAS_DARK: (u8, u8, u8) = (0x0f, 0x10, 0x13);

/// Whether the theme settings.json shows is a dark one: `theme`, or with `system`, `theme.dark` or `theme.light`
/// as macOS is. The light themes say so in their id.
fn dark_canvas(theme: Option<&str>, light: Option<&str>, dark: Option<&str>, system_dark: bool) -> bool {
    let id = match theme.unwrap_or("system") {
        "system" if system_dark => dark.unwrap_or("dark"),
        "system" => light.unwrap_or("light"),
        id => id,
    };
    !(id.contains("light") || id.contains("latte"))
}

/// The theme's ground, as settings.json sets it, for `window` (macOS's appearance when the theme follows it).
fn canvas_of<R: tauri::Runtime>(settings: &std::path::Path, window: &tauri::WebviewWindow<R>) -> tauri::window::Color {
    let settings = settings.to_path_buf();
    let text = |key: &str| user_settings::value(&settings, key).and_then(|v| v.as_str().map(str::to_owned));
    let system_dark = window.theme().is_ok_and(|t| t == tauri::Theme::Dark);
    let dark = dark_canvas(
        text("theme").as_deref(),
        text("theme.light").as_deref(),
        text("theme.dark").as_deref(),
        system_dark,
    );
    let (r, g, b) = if dark { CANVAS_DARK } else { CANVAS_LIGHT };
    tauri::window::Color(r, g, b, 255)
}

/// The window opens on the theme's ground rather than the webview's white, before the page (and its launch screen,
/// AVA alone) paints.
fn launch_canvas(app: &tauri::App, settings: &std::path::Path) {
    let Some(main) = app.get_webview_window("main") else {
        return;
    };
    let _ = main.set_background_color(Some(canvas_of(settings, &main)));
}

/// The theme's ground for a window opened later (a pop-out), so it never flashes white.
pub(crate) fn canvas_color(app: &tauri::AppHandle) -> Option<tauri::window::Color> {
    let settings = app.try_state::<user_settings::SettingsPath>()?;
    let main = app.get_webview_window("main")?;
    Some(canvas_of(&settings.0, &main))
}

pub fn run() {
    let context = tauri::generate_context!();
    // Windows: the WSL distro's home and shell (settings.json's `wsl.distro`, else WSL's default), before any thread
    // starts.
    wsl::setup(&context.config().identifier);
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu);
    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(browser::external_links())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // The inbox's notifications, when AVA is not in front.
        .plugin(tauri_plugin_notification::init())
        // The window opens at the size and place it was closed at.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED
                        | tauri_plugin_window_state::StateFlags::FULLSCREEN,
                )
                // The desktop companion covers a screen's work area, set each time it shows.
                .with_denylist(&[companion::WINDOW])
                .build(),
        )
        // Saved as soon as the window moves or resizes: `tauri dev` kills the app on each rebuild, and a killed app
        // never gets to save on close.
        .on_window_event(|window, event| {
            if window.label() == companion::WINDOW {
                return;
            }
            // The pet and the pop-out windows do not outlive the app's window.
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                if let Some(pet) = window.app_handle().get_webview_window(companion::WINDOW) {
                    let _ = pet.destroy();
                }
                popout::close_all(window.app_handle());
            }
            // A pop-out window closed: the main window takes back its terminals and chats.
            if popout::is_popout(window.label()) && matches!(event, tauri::WindowEvent::Destroyed) {
                popout::closed(window.app_handle(), window.label());
            }
            if matches!(event, tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_)) {
                save_window_soon(window.app_handle().clone());
            }
            // Closing the window with unsaved files: the page asks what to do with them first.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event
                && window.label() == "main"
                && hold_quit(window.app_handle())
            {
                api.prevent_close();
            }
        })
        .setup(|app| {
            if let Ok(dir) = app.path().app_log_dir() {
                logging::start(&dir);
            }
            std::thread::spawn(ava_skills::refresh);
            let dir = app.path().app_data_dir()?;
            launch_canvas(app, &dir.join("settings.json"));
            let store = store::Store::open(dir.join("ava.json"))?;
            // No call holds an ask after a restart: the open ones take the late path.
            asks::deliver::on_start(&store);
            let settings = user_settings::SettingsPath(dir.join("settings.json"));
            // Keep awake, quota tracking and agent accounts live in settings.json: moved there once, then read.
            let keep_awake = user_settings::migrate(&settings, &store);
            app.manage(store);
            app.manage(settings);
            app.manage(usage::UsageState::default());
            app.manage(terminal::Terminals::default());
            app.manage(chat::Chats::default());
            app.manage(popout::Popouts::default());
            app.manage(subagents::Watches::default());
            app.manage(events::Events::open(dir.join("events")));
            app.manage(updates::Pending::default());
            app.manage(discord::Presence::start());
            app.manage(ide::Ide::start(app.handle().clone()));
            board::open_token(&dir);
            board::start(app.handle().clone());
            sync::start(app.handle().clone());
            app.manage(browser::Servers::default());
            app.manage(design::open::Canvases::default());
            app.manage(asks::wait::AskWaits::default());
            app.manage(design::server::Servers::default());
            app.manage(watch::Watches::default());
            app.manage(lsp::Servers::default());
            app.manage(dap::Debugger::default());
            app.manage(copilot::Copilot::default());
            app.manage(status::Awake::start(keep_awake));
            let settings_file = app.state::<user_settings::SettingsPath>().0.clone();
            runs::init(settings_file.clone());
            app.manage(watchdog::Watchdog::start(app.handle().clone(), settings_file));
            // Runs left unfinished by the last launch end; the scheduler starts automations from now on.
            runs::recover(&app.state::<store::Store>());
            delegations::recover(&app.state::<store::Store>());
            automations::start(app.handle().clone());
            limit_resume::start(app.handle().clone());
            // The checks of the pull requests agents work on.
            ci::start(app.handle().clone());
            forge::start(app.handle().clone());
            // Finding Claude Code reads the login shell's PATH: off the main thread.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let store = handle.state::<store::Store>();
                quota::enable_by_default(&store, &handle.state::<user_settings::SettingsPath>());
                folders::detect_paths(&store);
                integrations::forget_claude_servers(&store);
                // Agents' configs from before AVA's local token get it.
                board::migrate(&store);
            });
            Ok(())
        })
        .invoke_handler(off_main_thread(tauri::generate_handler![
            logging::log_ui_error,
            wsl::wsl_status,
            wsl::wsl_distros,
            bots::list_bots,
            bots::can_draw_bot_avatar,
            bots::draw_bot_avatar,
            bots::save_bot,
            bots::delete_bot,
            bots::save_project_bot,
            bots::delete_project_bot,
            bots::add_member,
            bots::save_member,
            bots::delete_member,
            org_chart::save_team_chart,
            bots::project_messages,
            bots::send_message,
            bots::read_messages,
            bots::member_memory,
            events::agent_events,
            runs::list_runs,
            runs::start_run,
            runs::cancel_run,
            runs::run_transcript,
            delegations::list_delegations,
            delegations::cancel_delegation,
            delegations::verify_delegation,
            delegations::approve_delegation,
            automations::list_automations,
            automations::save_automation,
            automations::set_automation_enabled,
            automations::delete_automation,
            automations::run_automation_now,
            automation_templates::automation_templates,
            events::member_states,
            inbox::inbox,
            inbox::inbox_snooze,
            inbox::inbox_wake,
            inbox::inbox_dismiss,
            inbox::inbox_alert,
            asks::asks_reply,
            asks::asks_skip,
            ci::ci_status,
            ci::ci_refresh,
            pulls::pull_view,
            pulls::pull_review,
            pulls::pull_merge,
            pulls::pull_auto_merge_off,
            pulls::pull_set_draft,
            pulls::pull_delete_branch,
            pull_review::pull_files,
            pull_review::pull_file_texts,
            pull_review::pull_commits,
            pull_review::pull_discussion,
            pull_review::pull_comment,
            pull_review::pull_thread_start,
            pull_review::pull_thread_reply,
            pull_review::pull_thread_resolve,
            pull_pipelines::pull_pipelines,
            pull_pipelines::pull_job_log,
            pull_pipelines::pull_pipeline_action,
            pull_pipelines::pull_job_action,
            ci::ci_fix_plan,
            ci::ci_fix_sent,
            ci::ci_fix_run,
            lint::lint_file,
            lint_project::lint_project,
            snippets::snippets,
            snippets::open_snippets,
            snippets::import_snippets,
            file_ops::create_entry,
            file_ops::rename_entry,
            file_ops::duplicate_entry,
            file_ops::paste_entries,
            file_ops::trash_entries,
            file_ops::move_entries,
            file_ops::import_file,
            file_ops::import_folder,
            scripts::project_scripts,
            test_debug::test_debug_config,
            testing::test_discover,
            testing::test_run,
            testing::test_stop,
            themes::custom_themes,
            themes::installed_themes,
            themes::import_theme,
            themes::remove_theme,
            themes::pick_theme_file,
            user_settings::settings_file,
            user_settings::set_setting,
            companion::companion_state,
            companion::set_companion_ava,
            companion::track_companion_time,
            companion::companion_window,
            companion::companion_hit,
            app_icon::set_app_icon,
            app_icon::icon_backgrounds,
            app_icon::delete_icon_background,
            app_icon::generate_icon_background,
            user_settings::open_settings_file,
            user_settings::list_fonts,
            user_settings::reduce_transparency,
            projects::list_projects,
            projects::create_project,
            projects::update_project,
            projects::delete_project,
            website::set_project_website,
            website::fetch_project_icon,
            projects::add_service,
            manifest::inspect_service,
            manifest::split_service,
            projects::add_services,
            projects::update_service,
            projects::set_service_icon,
            projects::set_project_logo,
            projects::set_project_tabs,
            projects::set_project_addons,
            projects::remove_service,
            tasks::create_task,
            tasks::update_task,
            tasks::move_task,
            workflow::set_workflow,
            properties::set_properties,
            properties::set_service_properties,
            sprints::set_sprints_enabled,
            sprints::save_sprint,
            sprints::start_sprint,
            sprints::close_sprint,
            sprints::delete_sprint,
            tasks::delete_task,
            tasks::add_task_comment,
            tasks::delete_task_comment,
            agents::agents_overview,
            opencode::agent_models,
            agents::agent_add_account,
            agents::agent_sign_in,
            agents::agent_open,
            agents::agent_set_active,
            agents::agent_remove_account,
            quota::claude_quota_enable,
            quota::claude_quota_disable,
            usage::usage_report,
            status::keep_awake_status,
            status::set_keep_awake,
            macos_permissions::macos_permissions,
            macos_permissions::open_macos_permission,
            status::cli_updates,
            status::cli_update,
            status::resources,
            status::listening_ports,
            watchdog::watchdog_status,
            watchdog::watchdog_admit,
            watchdog::watchdog_start_anyway,
            watchdog::watchdog_cancel,
            watchdog::stop_agent_process,
            cover::set_project_banner,
            cover::search_covers,
            repo_overview::repo_overview,
            files::list_dir,
            files::git_status,
            files::open_in_editor,
            files::open_with_default,
            files::open_in_terminal,
            files::preferred_editor,
            folders::pick_project_path,
            folders::open_project_folder,
            folders::sync_project_repo,
            folders::clear_project_path,
            mcp::project_mcp,
            mcp::search_mcp,
            mcp::add_mcp,
            integrations::integrations_global,
            integrations::integration_connect,
            integrations::integration_disconnect,
            integrations::integrations_resolved,
            integrations::integration_reveal,
            integrations::catalog::integrations_catalog,
            integrations::servers::integration_servers,
            integrations::servers::integration_server_add,
            integrations::servers::integration_server_remove,
            integrations::servers::integration_dismiss,
            code::read_file,
            code::read_image,
            code::write_file,
            code::list_files,
            code::search_text,
            sessions::project_sessions,
            sessions::create_session,
            sessions::session_agent,
            sessions::codex_conversation,
            sessions::open_session,
            sessions::remove_session,
            sessions::set_workspace,
            sessions::import_sessions,
            sessions::move_worktrees_into_ava,
            sessions::rename_session,
            session_groups::add_session_repo,
            session_groups::remove_session_repo,
            isolation::session_isolation,
            goals::set_session_goal,
            goals::clear_session_goal,
            goals::session_goal_turn,
            aside::session_aside,
            aside::session_asides,
            mcp_share::mcp_sharing,
            mcp_share::set_mcp_shared,
            terminal::terminal_open,
            terminal::terminal_attach,
            popout::popout_open,
            popout::popout_spec,
            popout::popout_update,
            popout::popout_close,
            popout::popout_focus,
            subagents::session_subagents,
            subagents::subagent_counts,
            subagents::subagent_transcript,
            subagents::watch_subagents,
            subagents::unwatch_subagents,
            terminal::terminal_write,
            terminal::terminal_stage_drop,
            terminal::terminal_resize,
            terminal::terminal_close,
            chat::chat_open,
            chat::chat_send,
            chat::chat_answer,
            chat::chat_interrupt,
            chat::chat_close,
            chat::chat_attach,
            chat::chat_history,
            chat::chat_file,
            chat::chat_processes,
            chat::chat_configure,
            chat::chat_stage_file,
            chat::machine_name,
            browser::browser_open,
            browser::browser_bounds,
            browser::browser_snapshot,
            browser::browser_go,
            browser::browser_close,
            browser::browser_eval,
            annotate::annotations_message,
            browser::serve_file,
            docker::docker_overview,
            docker::docker_stats,
            railway::railway_status,
            railway::railway_projects,
            railway::railway_overview,
            railway::railway_usage,
            railway::railway_environment,
            railway::railway_deployments,
            railway::railway_logs,
            railway::railway_service_metrics,
            railway::railway_deployment_action,
            railway::set_railway_project,
            cloudflare::cloudflare_connected,
            cloudflare::cloudflare_zones,
            cloudflare::set_cloudflare_zone,
            cloudflare::cloudflare_zone,
            cloudflare::cloudflare_analytics,
            cloudflare::cloudflare_set_setting,
            cloudflare::cloudflare_purge,
            cloudflare::cloudflare_dns,
            cloudflare::cloudflare_dns_save,
            cloudflare::cloudflare_dns_delete,
            cloudflare::cloudflare_buckets,
            cloudflare::cloudflare_bucket_create,
            cloudflare::cloudflare_bucket_url,
            cloudflare::cloudflare_objects,
            cloudflare::cloudflare_object_upload,
            cloudflare::cloudflare_object_download,
            cloudflare::cloudflare_object_delete,
            cloudflare::cloudflare_workers,
            discord::discord_presence,
            commit::commit_skill,
            commit::generate_commit_message,
            inline_edit::inline_edit,
            ide::ide_selection,
            ide::ide_diagnostics,
            ide::ide_at_mention,
            ava_mcp::ava_mcp_servers,
            board::board_mcp_url,
            board::board_mcp_header,
            updates::update_check,
            updates::update_install,
            updates::app_releases,
            updates::app_branch_builds,
            projects::track_time,
            stt::stt_status,
            stt::stt_install,
            stt::stt_setup_whisper,
            stt::stt_download,
            stt::stt_transcribe,
            projects::set_project_setting,
            rail::project_rail,
            rail::set_project_rail,
            repo_overview::project_versions,
            repo_overview::project_releases,
            repo_overview::profile_readme,
            repo_overview::repos_summary,
            repos::locate_service_folders,
            repos::link_project_org,
            repos::dismiss_org_repos,
            repos::set_repo_focus,
            repos::clone_service,
            repos::folder_plan,
            repos::set_project_folder,
            repos::pick_folder,
            github::github_owners,
            github::github_owner_repos,
            tasks::save_task_view,
            tasks::delete_task_view,
            sessions::git_fetch,
            complete::code_complete,
            ai::ai_providers,
            ai::ai_provider_status,
            ai::ai_sign_in,
            ai::ai_sign_out,
            ai::ai_warm_up,
            copilot::copilot_install,
            copilot::copilot_finish_sign_in,
            copilot::copilot_complete,
            copilot::copilot_feedback,
            board::board_mcp_install,
            board::board_mcp_status,
            board::board_access,
            sync::shared_state,
            sync::sharing_server,
            sync::sync_sign_in,
            sync::sync_sign_in_providers,
            sync::sync_sign_in_poll,
            sync::sync_session,
            sync::sync_sign_out,
            sync::share_project,
            sync::join_shared,
            sync::copy_open_tasks,
            sync::pending_joins,
            sync::cancel_join,
            sync::shared_for_repo,
            sync::set_shared_member,
            sync::decline_shared_request,
            sync::set_shared_auto_accept,
            sync::force_release,
            sync::leave_shared,
            sync::resolve_shared_conflict,
            board::set_board_access,
            ava_skills::ava_skills,
            ava_skills::install_ava_skills,
            ava_skills::remove_ava_skills,
            assignees::assign_person,
            assignees::sync_task_people,
            assignees::repo_people,
            ide::ide_workspace,
            ide::ide_diff,
            home_chat::home_chats,
            home_chat::home_chat_save,
            home_chat::home_chat_delete,
            memory::pick_vault,
            memory::project_memory,
            memory_import::claude_memories,
            memory_import::import_claude_memories,
            limits::limit_fallbacks,
            limits::limit_handover,
            limit_resume::limit_stops,
            limit_resume::limit_resume,
            limit_resume::limit_resume_cancel,
            limit_resume::limit_take_reopens,
            memory::read_note,
            memory::write_note,
            memory::vault_notes,
            memory_graph::vault_graph,
            memory_graph::vault_search,
            memory::read_vault_note,
            memory::write_vault_note,
            memory::vault_sync_status,
            memory::vault_sync,
            memory::vault_publish,
            docker::docker_action,
            simulator::simulator_overview,
            simulator::simulator_action,
            simulator::simulator_open_url,
            simulator::simulator_screenshot,
            simulator::simulator_open_app,
            mcp::remove_mcp,
            skills::project_skills,
            skills::search_skills,
            skills::skill_leaderboard,
            skills::skill_audit,
            skills::add_skill,
            skills::remove_skill,
            github::github_account,
            github::github_cli_status,
            github::github_connect,
            github::github_disconnect,
            github::github_repos,
            gitlab::gitlab_accounts,
            gitlab::gitlab_cli_status,
            gitlab::gitlab_connect,
            gitlab::gitlab_disconnect,
            gitlab::gitlab_repos,
            gitlab::gitlab_groups,
            gitlab::gitlab_group_repos,
            gitlab_profile::gitlab_profile,
            profile::profile,
            profile::save_profile,
            profile::home_layout,
            profile::save_home_layout,
            pages::page_templates,
            pages::page_template,
            pages::project_pages,
            pages::create_project_page,
            pages::save_project_page,
            pages::delete_project_page,
            grafana::grafana_preview,
            grafana::import_grafana_page,
            grafana::page_monitoring_yaml,
            datasources::save_data_source,
            datasources::remove_data_source,
            datasources::test_data_source,
            datasources::grafana_datasources,
            metrics::metrics_query,
            metrics::metrics_variable_options,
            set_unsaved,
            watch::watch_folder,
            design::design_capture_done,
            design::sharpness::design_sharpness,
            design::design_canvas_open,
            design::design_canvas_apply,
            design::design_canvas_undo,
            design::design_canvas_redo,
            design::design_canvas_refresh,
            design::design_canvas_history,
            design::source::design_source_find,
            design::source::design_source_write,
            design::design_frame_add,
            design::design_media_save,
            design::design_media_url,
            design::design_pick_image,
            design::design_asset_from_path,
            design::design_export_png,
            design::design_server_config,
            design::design_server_set_config,
            design::design_server_start,
            design::design_server_stop,
            design::design_server_status,
            format::format_file,
            editorconfig::editor_config,
            lsp::lsp_start,
            lsp::lsp_send,
            lsp::lsp_stop,
            lsp::lsp_install,
            dap::dap_start,
            dap::dap_request,
            dap::dap_stop,
            dap::debug_set_breakpoints,
            dap::debug_source,
            dap::debug_set_exception_filters,
            dap_attach::debug_processes,
            dap_config::debug_exception_filters,
            dap_config::debug_breakpoints,
            dap_config::dap_configurations,
            dap_adapters::dap_adapters,
            dap_adapters::dap_install,
            lsp_edits::lsp_apply_edit,
            scm::scm_status,
            scm::scm_stage,
            scm::scm_unstage,
            scm::scm_discard,
            scm::scm_show,
            scm::scm_base,
            user_settings::workspace_settings,
            user_settings::keybindings_file,
            user_settings::save_keybindings,
            user_settings::editor_keybindings,
            imports::update_imports,
            user_settings::sync_settings,
            user_settings::open_keybindings_file,
            scm_history::scm_blame,
            scm_history::scm_file_log,
            scm_history::scm_graph,
            scm_history::scm_commit_files,
            scm_history::scm_show_at,
            scm_hunks::scm_stage_changes,
            scm::scm_merge_sides,
            scm::scm_commit,
            scm::scm_sync,
            scm::scm_branches,
            scm::scm_checkout,
            quit_app,
            profile::github_profile,
            profile::link_preview,
            profile::geocode,
            website::link_icon,
        ]))
        .build(context)
        .expect("error while building Ava")
        .run(|app, event| {
            // ⌘Q or Quit from the Dock with unsaved files (an exit AVA asks for itself has a code and goes through).
            if let tauri::RunEvent::ExitRequested { code: None, api, .. } = &event
                && hold_quit(app)
            {
                api.prevent_exit();
            }
            if let tauri::RunEvent::Exit = event {
                // The MCP servers shared between sessions go with AVA.
                mcp_share::stop_all();
                // Claude Code must not find a lock file of an AVA that is gone.
                if let Some(ide) = app.try_state::<Option<ide::Ide>>().and_then(|s| s.inner().clone()) {
                    ide.stop();
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::dark_canvas;

    #[test]
    fn the_window_opens_on_the_shown_theme_ground() {
        assert!(dark_canvas(None, None, None, true));
        assert!(!dark_canvas(None, None, None, false));
        assert!(!dark_canvas(Some("github-light"), None, None, true));
        assert!(dark_canvas(Some("dracula"), None, None, false));
        assert!(!dark_canvas(
            Some("system"),
            Some("catppuccin-latte"),
            Some("nord"),
            false
        ));
        assert!(dark_canvas(
            Some("system"),
            Some("catppuccin-latte"),
            Some("nord"),
            true
        ));
    }
}
