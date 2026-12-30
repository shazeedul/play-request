//! What is kept in the OS keychain: the key that seals secret environment values (src/vault.ts), and the company
//! server's session token (src/account.ts). Credential Manager on Windows, Keychain on macOS, the Secret Service on Linux.
use base64::Engine;
use keyring::{Entry, Error};

/// The app's name in the keychain, for the local agent, which has no Tauri config to read it from.
pub const SERVICE: &str = "com.playrequest.client";
const USER: &str = "values-key";
const SESSION: &str = "session";

/// The key as base64, made the first time it is asked for.
pub fn key(service: &str) -> Result<String, String> {
    let service = service.to_string();
    on_own_thread(move || read_or_make(&service))
}

/// The session token, or None when signed out.
pub fn session(service: &str) -> Result<Option<String>, String> {
    let service = service.to_string();
    on_own_thread(move || match Entry::new(&service, SESSION).map_err(failed)?.get_password() {
        Ok(token) => Ok(Some(token)),
        Err(Error::NoEntry) => Ok(None),
        Err(e) => Err(failed(e)),
    })
}

/// Keeps the session token; None removes it.
pub fn save_session(service: &str, token: Option<String>) -> Result<(), String> {
    let service = service.to_string();
    on_own_thread(move || {
        let entry = Entry::new(&service, SESSION).map_err(failed)?;
        match token {
            Some(token) => entry.set_password(&token).map_err(failed),
            None => match entry.delete_credential() {
                Ok(()) | Err(Error::NoEntry) => Ok(()),
                Err(e) => Err(failed(e)),
            },
        }
    })
}

/// A thread of its own: the Linux keychain client blocks, which it may not do inside the agent's async runtime.
fn on_own_thread<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    std::thread::spawn(f).join().map_err(|_| "The keychain can't be read.".to_string())?
}

fn failed(e: Error) -> String {
    format!("The keychain can't be used: {e}")
}

fn read_or_make(service: &str) -> Result<String, String> {
    let entry = Entry::new(service, USER).map_err(failed)?;
    match entry.get_password() {
        Ok(key) => Ok(key),
        Err(Error::NoEntry) => {
            let mut bytes = [0u8; 32];
            getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
            let key = base64::engine::general_purpose::STANDARD.encode(bytes);
            entry.set_password(&key).map_err(failed)?;
            Ok(key)
        }
        Err(e) => Err(failed(e)),
    }
}

#[tauri::command]
pub fn secret_key(app: tauri::AppHandle) -> Result<String, String> {
    key(&app.config().identifier)
}

#[tauri::command]
pub fn session_token(app: tauri::AppHandle) -> Result<Option<String>, String> {
    session(&app.config().identifier)
}

#[tauri::command]
pub fn save_session_token(app: tauri::AppHandle, token: Option<String>) -> Result<(), String> {
    save_session(&app.config().identifier, token)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_is_made_once_and_then_read_back() {
        let service = format!("dev.playrequest.test-{}", std::process::id());
        let first = key(&service).unwrap();
        assert_eq!(first.len(), 44);
        assert_eq!(key(&service).unwrap(), first);
        Entry::new(&service, USER).unwrap().delete_credential().unwrap();
    }

    #[test]
    fn a_session_token_is_saved_read_and_removed() {
        let service = format!("dev.playrequest.test-session-{}", std::process::id());
        assert_eq!(session(&service).unwrap(), None);
        save_session(&service, Some("first".into())).unwrap();
        assert_eq!(session(&service).unwrap().as_deref(), Some("first"));
        save_session(&service, Some("second".into())).unwrap();
        assert_eq!(session(&service).unwrap().as_deref(), Some("second"));
        save_session(&service, None).unwrap();
        assert_eq!(session(&service).unwrap(), None);
        save_session(&service, None).unwrap(); // signing out twice is not an error
    }
}
