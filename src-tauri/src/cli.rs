//! Command-line arguments:
//!
//!   phanes                 reopen the last workspace and tabs
//!   phanes notes.md        open the file; its folder becomes the workspace
//!   phanes ~/notes         open the folder as the workspace
//!   phanes .               same, for the current directory
//!
//! Relative paths resolve against the directory Phanes was started from.
//! A path that does not exist opens as a new, unsaved file at that path.

use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LaunchPath {
    path: String,
    exists: bool,
    is_dir: bool,
}

pub struct LaunchArgs(pub Vec<LaunchPath>);

/// The directory the user started Phanes from. AppImages run from their own
/// mount, so prefer the original directory the AppImage runtime records.
fn start_dir() -> PathBuf {
    std::env::var_os("OWD")
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_else(|| PathBuf::from("/"))
}

/// Make a path absolute and drop `.` and `..` without touching the disk
/// (the file may not exist yet).
fn absolute(base: &Path, arg: &str) -> PathBuf {
    let raw = Path::new(arg);
    let joined = if raw.is_absolute() { raw.to_path_buf() } else { base.join(raw) };
    let mut out = PathBuf::new();
    for part in joined.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// The path in a `file://` URI, decoded (`%20` is a space), for launchers
/// that pass URIs. Only this machine's: no host, or `localhost`.
fn uri_path(arg: &str) -> Option<String> {
    let rest = arg.strip_prefix("file://")?;
    let rest = rest.strip_prefix("localhost").unwrap_or(rest);
    if !rest.starts_with('/') {
        return None;
    }
    let bytes = rest.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = bytes.get(i + 1..i + 3).and_then(|h| std::str::from_utf8(h).ok());
        match (bytes[i], hex.and_then(|h| u8::from_str_radix(h, 16).ok())) {
            (b'%', Some(byte)) => {
                out.push(byte);
                i += 3;
            }
            (byte, _) => {
                out.push(byte);
                i += 1;
            }
        }
    }
    Some(String::from_utf8_lossy(&out).into_owned())
}

/// Resolve links in the path's folders, as `open_workspace` does for the
/// workspace, so a file reached through a linked folder is the same tab as
/// in the tree, not a second one. The file keeps its own name: the tree
/// lists a linked file under that name. A folder is resolved whole.
fn resolve_links(path: PathBuf) -> PathBuf {
    if path.is_dir() {
        return std::fs::canonicalize(&path).unwrap_or(path);
    }
    match (path.parent().and_then(|dir| std::fs::canonicalize(dir).ok()), path.file_name()) {
        (Some(dir), Some(name)) => dir.join(name),
        _ => path,
    }
}

/// The path arguments: options (anything starting with `-`) are ignored,
/// except after `--`, which ends options as usual.
fn path_args(args: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut after_dashes = false;
    args.into_iter()
        .filter(|a| {
            if after_dashes {
                return true;
            }
            if a == "--" {
                after_dashes = true;
                return false;
            }
            !a.starts_with('-')
        })
        .collect()
}

/// Parse the process arguments.
pub fn parse() -> LaunchArgs {
    let base = start_dir();
    let paths = path_args(std::env::args().skip(1))
        .into_iter()
        .map(|arg| {
            let path = resolve_links(absolute(&base, &uri_path(&arg).unwrap_or(arg)));
            let meta = std::fs::metadata(&path).ok();
            LaunchPath {
                exists: meta.is_some(),
                is_dir: meta.map(|m| m.is_dir()).unwrap_or(false),
                path: path.to_string_lossy().into_owned(),
            }
        })
        .collect();
    LaunchArgs(paths)
}

/// The paths given on the command line, resolved.
#[tauri::command]
pub fn launch_paths(args: tauri::State<'_, LaunchArgs>) -> Vec<LaunchPath> {
    args.0.clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_relative_paths() {
        let base = Path::new("/home/me/notes");
        assert_eq!(absolute(base, "."), PathBuf::from("/home/me/notes"));
        assert_eq!(absolute(base, "a/../b.md"), PathBuf::from("/home/me/notes/b.md"));
        assert_eq!(absolute(base, "../x"), PathBuf::from("/home/me/x"));
        assert_eq!(absolute(base, "/tmp/y.md"), PathBuf::from("/tmp/y.md"));
    }

    #[test]
    fn decodes_file_uris() {
        let path = |arg| uri_path(arg).map(PathBuf::from);
        assert_eq!(path("file:///home/me/My%20Notes/a.md"), Some(PathBuf::from("/home/me/My Notes/a.md")));
        assert_eq!(path("file://localhost/tmp/%C3%A9t%C3%A9.md"), Some(PathBuf::from("/tmp/été.md")));
        assert_eq!(path("file:///tmp/100%zz%2"), Some(PathBuf::from("/tmp/100%zz%2")));
        assert_eq!(path("file://elsewhere/tmp/a.md"), None);
        assert_eq!(path("/tmp/a%20b.md"), None);
    }

    #[test]
    fn resolves_linked_folders_but_not_the_file() {
        let dir = std::env::temp_dir().join(format!("phanes-cli-links-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("notes")).unwrap();
        std::fs::write(dir.join("notes/a.md"), "a").unwrap();
        std::os::unix::fs::symlink(dir.join("notes"), dir.join("link")).unwrap();
        std::os::unix::fs::symlink(dir.join("notes/a.md"), dir.join("notes/b.md")).unwrap();
        let real = std::fs::canonicalize(dir.join("notes")).unwrap();

        assert_eq!(resolve_links(dir.join("link/a.md")), real.join("a.md"));
        assert_eq!(resolve_links(dir.join("link/new.md")), real.join("new.md"));
        assert_eq!(resolve_links(dir.join("link/b.md")), real.join("b.md"));
        assert_eq!(resolve_links(dir.join("link")), real);
        assert_eq!(resolve_links(PathBuf::from("/no/such/dir/x.md")), PathBuf::from("/no/such/dir/x.md"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn skips_options_until_double_dash() {
        let args = ["-v", "a.md", "--", "-odd-name.md", "b"].map(String::from);
        assert_eq!(path_args(args), vec!["a.md", "-odd-name.md", "b"]);
    }
}
