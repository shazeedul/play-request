//! A collection is a folder; each request is a `<name>.req.json` file in it.
//! Names use `/` for subfolders, e.g. `users/Get user`. A folder (and the collection itself) can hold a `folder.json`
//! with what its requests share: today, their auth.

use std::fs;
use std::path::{Path, PathBuf};

const EXT: &str = ".req.json";
const FOLDER_FILE: &str = "folder.json";

/// A name or folder path made only of parts that can't escape the collection or break on Windows.
fn bad_part(part: &str) -> bool {
    part.is_empty()
        || part != part.trim()
        || part.starts_with('.')
        || part.ends_with('.')
        || part.contains(['\\', ':', '*', '?', '"', '<', '>', '|'])
        || part.chars().any(char::is_control)
        || is_windows_device(part)
}

/// Maps a request name to its file inside `root`, refusing names that could escape it or that Windows can't store.
fn request_path(root: &str, name: &str) -> Result<PathBuf, String> {
    let mut path = PathBuf::from(root);
    for part in name.split('/') {
        if bad_part(part) {
            return Err(format!(
                "Invalid request name \"{name}\": use letters, spaces and / for folders"
            ));
        }
        path.push(part);
    }
    let mut file = path.into_os_string();
    file.push(EXT);
    Ok(file.into())
}

/// The `folder.json` of a folder inside `root` (`""` is the collection itself), with the same rules for the folder's name.
fn folder_path(root: &str, folder: &str) -> Result<PathBuf, String> {
    let mut path = PathBuf::from(root);
    if !folder.is_empty() {
        for part in folder.split('/') {
            if bad_part(part) {
                return Err(format!(
                    "Invalid folder name \"{folder}\": use letters, spaces and / for folders"
                ));
            }
            path.push(part);
        }
    }
    path.push(FOLDER_FILE);
    Ok(path)
}

/// Windows treats CON, NUL, COM1..9 and so on as devices whatever the extension, so `CON.req.json` can't be a file.
fn is_windows_device(part: &str) -> bool {
    let stem = part.split('.').next().unwrap_or("").to_ascii_lowercase();
    matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
        || (stem.len() == 4
            && (stem.starts_with("com") || stem.starts_with("lpt"))
            && matches!(stem.as_bytes()[3], b'1'..=b'9'))
}

fn io_err(path: &Path) -> impl Fn(std::io::Error) -> String + '_ {
    move |e| format!("{}: {e}", path.display())
}

/// Request names in `root`: each folder's own files first, then its subfolders. Skips dot folders and node_modules.
#[tauri::command]
pub fn list_requests(root: String) -> Result<Vec<String>, String> {
    let mut names = Vec::new();
    walk(Path::new(&root), "", &mut names)?;
    Ok(names)
}

fn walk(dir: &Path, prefix: &str, names: &mut Vec<String>) -> Result<(), String> {
    let mut entries = fs::read_dir(dir)
        .and_then(|it| it.collect::<Result<Vec<_>, _>>())
        .map_err(io_err(dir))?;
    entries.sort_by_key(|e| e.file_name().to_string_lossy().to_lowercase());
    let mut folders = Vec::new();
    for entry in entries {
        let file = entry.file_name().to_string_lossy().into_owned();
        if file.starts_with('.') || file == "node_modules" {
            continue;
        }
        // file_type() doesn't follow symlinks, so linked folders can't loop.
        if entry.file_type().map_err(io_err(&entry.path()))?.is_dir() {
            folders.push(file);
        } else if let Some(stem) = file.strip_suffix(EXT) {
            names.push(format!("{prefix}{stem}"));
        }
    }
    for folder in folders {
        walk(&dir.join(&folder), &format!("{prefix}{folder}/"), names)?;
    }
    Ok(())
}

#[tauri::command]
pub fn load_request(root: String, name: String) -> Result<String, String> {
    let path = request_path(&root, &name)?;
    fs::read_to_string(&path).map_err(io_err(&path))
}

/// Saves `content` as `name`. With `old` set to a different name this is a rename/move; never overwrites another request.
#[tauri::command]
pub fn save_request(
    root: String,
    old: Option<String>,
    name: String,
    content: String,
) -> Result<(), String> {
    let path = request_path(&root, &name)?;
    let moved_from = match old.as_deref() {
        Some(old) if old != name => Some(request_path(&root, old)?).filter(|p| p.exists()),
        _ => None,
    };
    // A case-only rename on Windows points at the same file, which is fine to "overwrite".
    let same_file = |a: &Path| fs::canonicalize(a).ok() == fs::canonicalize(&path).ok();
    if path.exists()
        && old.as_deref() != Some(name.as_str())
        && !moved_from.as_deref().is_some_and(same_file)
    {
        return Err(format!("A request named \"{name}\" already exists"));
    }

    let dir = path.parent().expect("request path has a parent");
    fs::create_dir_all(dir).map_err(io_err(dir))?;
    if let Some(from) = moved_from {
        fs::rename(&from, &path).map_err(io_err(&from))?;
    }
    // Write a temp file then rename over, so a crash mid-write never leaves a half-written request.
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, content).map_err(io_err(&tmp))?;
    fs::rename(&tmp, &path).map_err(io_err(&path))
}

/// Deletes the request file permanently (the UI asks twice first).
#[tauri::command]
pub fn delete_request(root: String, name: String) -> Result<(), String> {
    let path = request_path(&root, &name)?;
    fs::remove_file(&path).map_err(io_err(&path))
}

/// The text of a folder's `folder.json` (`folder` is `""` for the collection itself), or `""` when it has none.
#[tauri::command]
pub fn load_folder(root: String, folder: String) -> Result<String, String> {
    let path = folder_path(&root, &folder)?;
    match fs::read_to_string(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        other => other.map_err(io_err(&path)),
    }
}

/// Saves a folder's `folder.json`; blank `content` removes it. The folder has to exist already (a request put it there).
#[tauri::command]
pub fn save_folder(root: String, folder: String, content: String) -> Result<(), String> {
    let path = folder_path(&root, &folder)?;
    if content.trim().is_empty() {
        return match fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(io_err(&path)(e)),
            _ => Ok(()),
        };
    }
    let dir = path.parent().expect("folder path has a parent");
    fs::create_dir_all(dir).map_err(io_err(dir))?;
    // Write a temp file then rename over, so a crash mid-write never leaves a half-written file.
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, content).map_err(io_err(&tmp))?;
    fs::rename(&tmp, &path).map_err(io_err(&path))
}

/// Writes an exported file where the user chose in the save dialog. Only the desktop app has this command: the local agent
/// doesn't offer it, so a web page can't write files through it.
#[tauri::command]
pub fn write_text_file(path: String, content: String) -> Result<(), String> {
    let path = PathBuf::from(path);
    if !path.is_absolute() {
        return Err(format!("{}: not a full path", path.display()));
    }
    fs::write(&path, content).map_err(io_err(&path))
}

/// Writes a saved response body (sent as base64) where the user chose in the save dialog. Desktop only, like write_text_file.
#[tauri::command]
pub fn write_bytes_file(path: String, base64: String) -> Result<(), String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64.as_bytes())
        .map_err(|e| format!("Not valid base64: {e}"))?;
    let path = PathBuf::from(path);
    if !path.is_absolute() {
        return Err(format!("{}: not a full path", path.display()));
    }
    fs::write(&path, bytes).map_err(io_err(&path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_names_that_escape_or_break_the_folder() {
        for bad in [
            "",
            "../x",
            "a/../b",
            "a\\b",
            ".hidden",
            "a/",
            "trailing.",
            " pad",
            "c:x",
            "a?",
            "CON",
            "a/nul.x",
            "Com1",
            "lpt9",
        ] {
            assert!(
                request_path("root", bad).is_err(),
                "{bad:?} should be rejected"
            );
        }
        let ok = request_path("root", "users/Get user").unwrap();
        assert_eq!(
            ok,
            Path::new("root").join("users").join("Get user.req.json")
        );
        // Near misses are fine: COM10 and "console" are not devices.
        for fine in ["com10", "console", "a.con"] {
            assert!(
                request_path("root", fine).is_ok(),
                "{fine:?} should be allowed"
            );
        }
    }

    #[test]
    fn save_list_rename_and_delete() {
        let root = std::env::temp_dir().join(format!("play-request-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join("package.json"), "{}").unwrap(); // not a request
        let r = root.to_string_lossy().into_owned();
        let s = |s: &str| s.to_string();

        save_request(r.clone(), None, s("b"), s("B1")).unwrap();
        save_request(r.clone(), None, s("users/a"), s("A1")).unwrap();
        save_request(r.clone(), None, s("A"), s("x")).unwrap();
        assert_eq!(list_requests(r.clone()).unwrap(), ["A", "b", "users/a"]);

        // New request may not take an existing name; saving under its own name overwrites.
        assert!(save_request(r.clone(), None, s("b"), s("nope")).is_err());
        save_request(r.clone(), Some(s("b")), s("b"), s("B2")).unwrap();
        assert_eq!(load_request(r.clone(), s("b")).unwrap(), "B2");

        // Rename/move keeps one file; moving onto another request is refused.
        save_request(r.clone(), Some(s("b")), s("users/b"), s("B3")).unwrap();
        assert_eq!(
            list_requests(r.clone()).unwrap(),
            ["A", "users/a", "users/b"]
        );
        assert!(save_request(r.clone(), Some(s("users/b")), s("users/a"), s("clobber")).is_err());
        assert_eq!(load_request(r.clone(), s("users/a")).unwrap(), "A1");

        // Case-only rename (same file on Windows) must rename, not refuse or lose the file.
        save_request(r.clone(), Some(s("A")), s("a"), s("x2")).unwrap();
        assert_eq!(
            list_requests(r.clone()).unwrap(),
            ["a", "users/a", "users/b"]
        );
        assert_eq!(load_request(r.clone(), s("a")).unwrap(), "x2");

        delete_request(r.clone(), s("users/b")).unwrap();
        assert_eq!(list_requests(r.clone()).unwrap(), ["a", "users/a"]);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn an_export_is_written_where_the_dialog_said_and_only_to_a_full_path() {
        let dir = std::env::temp_dir().join(format!("play-request-export-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("My API.postman_collection.json");
        write_text_file(file.to_string_lossy().into_owned(), "{\"a\":1}\n".into()).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "{\"a\":1}\n");
        write_text_file(file.to_string_lossy().into_owned(), "again".into()).unwrap(); // the dialog already asked about replacing it
        assert_eq!(fs::read_to_string(&file).unwrap(), "again");
        assert!(write_text_file("relative.json".into(), "x".into()).unwrap_err().contains("not a full path"));
        let missing = dir.join("no such folder").join("x.json");
        assert!(write_text_file(missing.to_string_lossy().into_owned(), "x".into()).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn saved_bytes_are_the_bytes_sent() {
        let dir = std::env::temp_dir().join(format!("play-request-bytes-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("pic.png");
        write_bytes_file(file.to_string_lossy().into_owned(), "iVBORw0KGgr/AA==".into()).unwrap();
        assert_eq!(fs::read(&file).unwrap(), vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0]);
        assert!(write_bytes_file(file.to_string_lossy().into_owned(), "not base64!".into()).unwrap_err().contains("Not valid base64"));
        assert!(write_bytes_file("rel.png".into(), "AA==".into()).unwrap_err().contains("not a full path"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_folder_keeps_its_settings_in_folder_json() {
        let root = std::env::temp_dir().join(format!("play-request-folder-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let r = root.to_string_lossy().into_owned();
        let s = |s: &str| s.to_string();
        save_request(r.clone(), None, s("users/a"), s("A")).unwrap();

        // Nothing saved yet is an empty answer, not an error: for the collection, a folder, and one that doesn't exist.
        for folder in ["", "users", "nowhere"] {
            assert_eq!(load_folder(r.clone(), s(folder)).unwrap(), "", "{folder:?}");
        }
        save_folder(r.clone(), s(""), s("{\"auth\":1}")).unwrap();
        save_folder(r.clone(), s("users"), s("{\"auth\":2}")).unwrap();
        assert_eq!(load_folder(r.clone(), s("")).unwrap(), "{\"auth\":1}");
        assert_eq!(load_folder(r.clone(), s("users")).unwrap(), "{\"auth\":2}");
        assert!(root.join("folder.json").is_file() && root.join("users").join("folder.json").is_file());
        // They are not requests, and they don't hide or rename any.
        assert_eq!(list_requests(r.clone()).unwrap(), ["users/a"]);
        // Saving again replaces it; blank removes it (and removing what isn't there is fine).
        save_folder(r.clone(), s("users"), s("{\"auth\":3}")).unwrap();
        assert_eq!(load_folder(r.clone(), s("users")).unwrap(), "{\"auth\":3}");
        save_folder(r.clone(), s("users"), s("  \n")).unwrap();
        save_folder(r.clone(), s("users"), s("")).unwrap();
        assert_eq!(load_folder(r.clone(), s("users")).unwrap(), "");
        assert!(!root.join("users").join("folder.json").exists());
        // The same rules as for request names: nothing outside the collection, nothing Windows can't store.
        for bad in ["../x", "a/../b", ".git", "a//b", "a/", "CON", "c:x"] {
            assert!(load_folder(r.clone(), s(bad)).is_err(), "{bad:?} should be rejected");
            assert!(save_folder(r.clone(), s(bad), s("{}")).is_err(), "{bad:?} should be rejected");
        }
        fs::remove_dir_all(&root).unwrap();
    }
}
