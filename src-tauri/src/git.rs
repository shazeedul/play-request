//! `git status` and commit for a collection folder, through the `git` installed on this computer. Only the folder's own
//! files are looked at and committed, whatever else the repository holds.

use std::process::Command;

fn git(root: &str, args: &[&str]) -> Result<String, String> {
    let mut command = Command::new("git");
    // fsmonitor is a program a repository's own config can name; a status must not start it.
    command.args(["-C", root, "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"]).args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // no console window
    }
    let out = command.output().map_err(|e| format!("git couldn't be run (is it installed?): {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        let err = String::from_utf8_lossy(&out.stderr);
        let said = if err.trim().is_empty() { String::from_utf8_lossy(&out.stdout) } else { err };
        Err(said.trim().to_string())
    }
}

/// `git status --porcelain --branch` for the files under `root`.
#[tauri::command]
pub fn git_status(root: String) -> Result<String, String> {
    git(&root, &["status", "--porcelain=v1", "--branch", "--untracked-files=all", "--", "."])
}

/// Stages and commits everything that changed under `root`.
#[tauri::command]
pub fn git_commit(root: String, message: String) -> Result<String, String> {
    if message.trim().is_empty() {
        return Err("Write a commit message first.".into());
    }
    git(&root, &["add", "-A", "--", "."])?;
    git(&root, &["commit", "-m", message.trim(), "--", "."])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commits_only_what_is_in_the_folder() {
        let dir = std::env::temp_dir().join(format!("pr-git-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("api")).unwrap();
        let root = dir.to_str().unwrap();
        let api = dir.join("api");
        let api = api.to_str().unwrap();
        assert!(git_status(api.into()).unwrap_err().contains("not a git repository"));
        for args in [["init", "-q", "."], ["config", "user.name", "t"], ["config", "user.email", "t@example.com"]] {
            git(root, &args).unwrap();
        }
        std::fs::write(dir.join("api/a.req.json"), "{}").unwrap();
        std::fs::write(dir.join("other.txt"), "x").unwrap();
        assert!(git_status(api.into()).unwrap().contains("?? api/a.req.json"));
        assert!(git_commit(api.into(), " ".into()).is_err());
        git_commit(api.into(), "add a".into()).unwrap();
        assert!(!git_status(api.into()).unwrap().contains("a.req.json"));
        assert!(git_status(root.into()).unwrap().contains("?? other.txt"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
