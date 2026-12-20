mod app_state;
mod appimage;
mod cli;
mod fs;
mod gtk_theme;
mod single_instance;
mod state_dir;
mod system_theme;
mod window;
mod window_state;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // First, while Phanes is still single-threaded: it changes PATH.
    appimage::isolate_system_programs();
    // Libraries' warnings go to the terminal: started from one, Phanes then
    // says for example why a file dialog fell back to zenity or failed.
    // RUST_LOG=debug shows more. The clipboard library warns on every GNOME
    // Wayland start that it falls back to X11, which is expected: errors only.
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("warn,arboard=error")).init();
    // The window's app id on Wayland and its class on X11: the name of the
    // launcher (Phanes.desktop), which is how a desktop finds the icon and
    // name that go with the window (KDE shows a generic icon otherwise).
    #[cfg(target_os = "linux")]
    gtk::glib::set_prgname(Some("Phanes"));
    let args = cli::parse();
    // Phanes is already running: it opens the paths, this one is done.
    let instance = single_instance::claim(&args);
    if let single_instance::Instance::Forwarded = instance {
        return;
    }
    let launch_token = single_instance::take_activation_token();
    // Before the window or the frontend read their saved state: files of an
    // older Phanes move from ~/.config/io.nayed.Phanes to ~/.local/state/phanes.
    state_dir::migrate();
    tauri::Builder::default()
        .manage(args)
        .manage(single_instance::OpenRequests::default())
        .manage(fs::Watching::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            if let Some(main) = app.get_webview_window("main") {
                // Shown by the frontend once its first render is in place; shown
                // anyway after a few seconds if the frontend never says so (it
                // failed to start), so there is something on screen to look at.
                window::setup(&main);
                window_state::restore_and_track(&main);
                #[cfg(target_os = "linux")]
                if let Some(token) = launch_token {
                    single_instance::use_launch_token(&main, token);
                }
                let fallback = main.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(4));
                    if !fallback.is_visible().unwrap_or(true) {
                        let _ = fallback.show();
                    }
                });
            }
            #[cfg(target_os = "linux")]
            if let single_instance::Instance::First(conn) = instance {
                single_instance::serve(conn, app.handle().clone());
            }
            system_theme::watch(app.handle());
            window::watch_button_layout(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_state::load_app_state,
            app_state::save_app_state,
            cli::launch_paths,
            single_instance::take_open_requests,
            single_instance::set_quitting,
            system_theme::system_color_scheme,
            gtk_theme::set_gtk_dark,
            window::title_bar_style,
            window::window_button_layout,
            fs::list_dir,
            fs::path_info,
            fs::read_text_file,
            fs::read_vimrc,
            fs::write_text_file,
            fs::create_file,
            fs::create_dir,
            fs::rename_path,
            fs::duplicate_path,
            fs::trash_path,
            fs::reveal_path,
            fs::open_workspace,
            fs::allow_asset_dir,
            fs::watch_dirs,
            fs::list_markdown_files,
            fs::search_workspace,
            fs::git_status,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Phanes");
}
