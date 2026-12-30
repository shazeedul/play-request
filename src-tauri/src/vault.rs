//! The key that seals secret environment values (src/vault.ts), kept in the OS keychain: Credential Manager on Windows,
//! Keychain on macOS, the Secret Service on Linux.
use base64::Engine;
use keyring::{Entry, Error};

/// The app's name in the keychain, for the local agent, which has no Tauri config to read it from.
pub const SERVICE: &str = "com.playrequest.client";
const USER: &str = "values-key";

/// The key as base64, made the first time it is asked for.
pub fn key(service: &str) -> Result<String, String> {
    let service = service.to_string();
    // A thread of its own: the Linux keychain client blocks, which it may not do inside the agent's async runtime.
    std::thread::spawn(move || read_or_make(&service)).join().map_err(|_| "The keychain can't be read.".to_string())?
}

fn read_or_make(service: &str) -> Result<String, String> {
    let failed = |e: Error| format!("The keychain can't be used: {e}");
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
}
