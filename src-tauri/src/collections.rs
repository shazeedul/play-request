//! A collection is a folder; each request is a `<name>.req.json` file in it.
//! Names use `/` for subfolders, e.g. `users/Get user`.

use std::fs;
use std::path::{Path, PathBuf};

const EXT: &str = ".req.json";

/// Maps a request name to its file inside `root`, refusing names that could escape it or that Windows can't store.
fn request_path(root: &str, name: &str) -> Result<PathBuf, String> {
    let mut path = PathBuf::from(root);
    for part in name.split('/') {
        let bad = part.is_empty()
            || part != part.trim()
            || part.starts_with('.')
            || part.ends_with('.')
            || part.contains(['\\', ':', '*', '?', '"', '<', '>', '|'])
            || part.chars().any(char::is_control)
            || is_windows_device(part);
        if bad {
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
}
