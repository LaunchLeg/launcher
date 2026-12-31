mod cloud;
mod download;
mod error;
mod files;
mod launch;
mod mods;
mod patches;
mod providers;
mod registry;
mod system;

pub fn run() {
    #[cfg(target_os = "linux")]
    system::webkit::avoid_wayland_crash();

    let mut context = tauri::generate_context!();
    // Caution! Everything before here runs in both app and crash reporter processes
    let reports = system::reports::init(context.config());
    // Everything after here runs in only the app process

    // Before any plugin reads the app's folders (persisted-scope does when it
    // starts)
    system::app_dirs::migrate(context.config_mut());
    let remember_window = system::window::remember(context.config_mut());
    system::autostart::hide_window(context.config_mut());
    // Before the first window opens: Tauri builds them before setup runs
    #[cfg(windows)]
    set_app_user_model_id(&context.config().identifier);

    tauri::Builder::default()
        // First, as the plugin asks: a second launch hands over to this one
        // before any other plugin starts. The window may be hidden in the
        // background (see background.rs).
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            system::background::show_main(app);
        }))
        .plugin(remember_window)
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_sentry::init_with_no_injection(&reports))
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_deep_link::init())
        .manage(providers::steam::session::LoginCode::default())
        .manage(launch::process::ProcessScanner::default())
        .manage(launch::watch::GameWatcher::default())
        .manage(launch::playtime::PlayWatches::default())
        .manage(download::DownloadCancels::default())
        .manage(providers::torrent::TorrentClient::default())
        .manage(download::settings::Transfer::default())
        .manage(download::activity::ActivityMonitor::default())
        .manage(system::links::StartLinkTaken::default())
        .setup(|app| {
            #[cfg(any(target_os = "linux", all(debug_assertions, windows)))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                app.deep_link().register_all()?;
            }
            let has_tray = system::background::init(app.handle());
            system::autostart::reveal(app.handle(), has_tray);
            system::presence::init(app.handle());
            launch::watch::init(app.handle());
            #[cfg(windows)]
            system::crash_log::watch(app.handle());
            Ok(())
        })
        .on_window_event(system::background::on_window_event)
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_persisted_scope::init())
        .invoke_handler(tauri::generate_handler![
            // Auth
            providers::steam::session::login_qr,
            providers::steam::session::login_creds,
            providers::steam::session::submit_guard_code,
            providers::steam::session::list_accounts,
            providers::steam::session::login_auto,
            providers::steam::session::sign_out,
            providers::steam::session::session_place,
            // Download
            providers::steam::manifest::fetch_manifest,
            providers::steam::download::download_game,
            download::cancel_download,
            providers::https::download_file,
            providers::https::unpack_parts,
            providers::https::discard_parts,
            providers::https::staged_parts,
            providers::partial::discard_partial,
            providers::page::challenge::asks_check,
            providers::unchanged::file_versions,
            providers::page::challenge::solve_challenge,
            providers::page::challenge::pick_download,
            providers::page::hosts::page_files,
            providers::actions::resolve_actions,
            providers::release::resolve_release,
            providers::request::resolve_request,
            providers::torrent::download_torrent,
            download::size::probe_download_size,
            download::activity::activity_stats,
            download::checksum::scoped_checksums,
            download::checksum::fetch_checksums,
            download::checksum::check_files,
            mods::remove::remove_files,
            mods::files::begin_mod_files,
            mods::files::finish_mod_files,
            mods::files::remove_mod_files,
            mods::files::shared_mod_files,
            mods::files::update_mod_files,
            files::keep::stash_files,
            files::keep::restore_files,
            files::keep::find_files,
            files::keep::match_files,
            files::keep::carry_kept,
            mods::local::keep_local_mod,
            mods::local::local_mod_dir,
            mods::local::list_local_mod,
            mods::local::install_local_mod,
            mods::local::delete_local_mod,
            mods::local::rename_instance_data,
            download::settings::set_transfer_settings,
            providers::torrent::seed::stop_seeding,
            providers::torrent::seed::list_seeding,
            // Registries
            registry::assets::sync_assets,
            registry::fetch::fetch_registry,
            registry::local::allow_registry_file,
            // Cloud
            cloud::cloud_connect,
            cloud::cloud_finish,
            cloud::cloud_status,
            cloud::cloud_disconnect,
            cloud::cloud_panel,
            cloud::cloud_data,
            cloud::cloud_save_data,
            cloud::cloud_upload_backups,
            cloud::cloud_fetch_newer,
            cloud::cloud_backups,
            cloud::cloud_fetch_backup,
            // Patches
            patches::patch_file,
            patches::config::patch_config,
            patches::config::read_config,
            patches::delta::patch_delta,
            patches::files::patch_files,
            patches::backup::begin_patch,
            patches::backup::end_patch,
            patches::backup::undo_patches,
            patches::preview::preview_patch,
            patches::script::prepare_script,
            patches::script::run_script,
            patches::program::find_programs,
            patches::program::run_program,
            // Launcher
            launch::compat::compat_status,
            launch::compat::compat_inspect,
            launch::start::start_game,
            launch::start::start_prefix_tool,
            launch::compat::compat_check_prefix,
            launch::compat::compat_reset_prefix,
            launch::compat::umu_install,
            launch::compat::umu_remove,
            launch::compat::scout_install,
            launch::compat::scout_remove,
            launch::utils::check_disk_space,
            launch::find::find_executables,
            launch::paths::uninstall_instance,
            files::relocate::move_instance,
            files::relocate::folder_sizes,
            files::usage::disk_usage,
            files::usage::find_leftovers,
            files::saves::find_saves,
            files::saves::list_save_folder,
            files::saves::guess_saves,
            files::saves::newer_save_backup,
            files::saves::backup_saves,
            files::saves::list_save_backups,
            files::saves::restore_saves,
            files::saves::delete_save_backup,
            files::saves::label_save_backup,
            files::saves::save_backups_dir,
            files::saves::set_save_backups_dir,
            providers::steam::library::find_steam_games,
            providers::steam::library::copy_steam_game,
            launch::process::running_games,
            launch::watch::watch_games,
            launch::process::stop_game,
            launch::process::wine_running,
            launch::playtime::watch_play,
            system::links::take_start_link,
            system::open::open_path,
            // Background
            system::background::sync_tray,
            system::background::set_quit_question,
            system::background::hide_main,
            system::background::restore_main,
            system::autostart::get_autostart,
            system::autostart::set_autostart,
            system::power::keep_awake,
            system::power::power_off,
            // Updates of the launcher
            system::updates::check_launcher_update,
            system::updates::backup_launcher_data,
            system::presence::presence_sync,
            system::presence::presence_game,
            system::presence::presence_game_ended,
            // Error reports
            system::reports::set_error_reports,
            system::crash_log::log_page_error,
            system::reports::bundle::list_logs,
            system::reports::bundle::read_log,
            system::reports::bundle::build_report,
            // Shortcuts
            system::shortcuts::create_shortcuts,
            system::shortcuts::shortcut_places,
            system::shortcuts::remove_shortcuts,
            system::steam_shortcuts::steam_shortcuts_ready,
        ])
        .run(context)
        .expect("error while running tauri application");
}

/// Gives the launcher's windows the app ID the installer gives its own
/// shortcut (the identifier). Without one, Windows picks the Start menu
/// shortcut that starts the launcher's exe, and the game shortcuts
/// (shortcuts.rs) do too: the taskbar then showed a game's icon and name.
#[cfg(windows)]
fn set_app_user_model_id(identifier: &str) {
    use windows::core::HSTRING;
    use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;

    // SAFETY: a plain call with a string that outlives it
    if let Err(err) = unsafe { SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(identifier)) }
    {
        eprintln!("The app ID could not be set: {err}");
    }
}
