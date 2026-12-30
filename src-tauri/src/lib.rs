pub mod agent;
pub mod collections;
pub mod git;
pub mod http;
pub mod mock;
pub mod oauth;
pub mod vault;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            agent::agent_start,
            agent::agent_stop,
            agent::agent_status,
            http::send,
            http::cancel_send,
            http::prepare_request,
            mock::mock_start,
            mock::mock_stop,
            mock::mock_log,
            oauth::oauth_listen,
            oauth::oauth_wait,
            oauth::oauth_cancel,
            collections::list_requests,
            collections::load_request,
            collections::save_request,
            collections::delete_request,
            collections::load_folder,
            collections::save_folder,
            vault::secret_key,
            vault::session_token,
            vault::save_session_token,
            git::git_status,
            git::git_commit,
            collections::write_text_file,
            collections::write_bytes_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
