mod files;
mod pty;
mod sessions;
mod usage;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(pty::PtyState::default())
        .invoke_handler(tauri::generate_handler![
            sessions::list_sessions,
            files::list_dir,
            files::copy_into,
            files::create_dir,
            files::move_into,
            files::rename_path,
            files::trash_paths,
            files::reveal_path,
            files::open_path,
            files::known_dirs,
            usage::usage_stats,
            pty::check_claude,
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
        ])
        .build(tauri::generate_context!())
        .expect("erro ao iniciar o Claude Fácil")
        .run(|app, event| {
            // Ao fechar o app, encerra os Claude Codes que ainda estiverem rodando.
            if let tauri::RunEvent::Exit = event {
                app.state::<pty::PtyState>().kill_all();
            }
        });
}
