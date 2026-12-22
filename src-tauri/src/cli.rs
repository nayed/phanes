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

/// The directory the user started Phanes from. An AppImage runs from its own
/// mount, so prefer the original directory its runtime records (`OWD`).
fn start_dir() -> PathBuf {
    let var = |name| std::env::var_os(name).map(PathBuf::from);
    var("OWD")
        .filter(|dir| dir.is_dir() && runs_from(var("APPDIR"), std::env::current_exe().ok()))
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_else(|| PathBuf::from("/"))
}

/// Whether Phanes itself is the AppImage mounted at `appdir`. A terminal that
/// is an AppImage leaves its own `APPDIR` and `OWD` to what it starts.
fn runs_from(appdir: Option<PathBuf>, exe: Option<PathBuf>) -> bool {
    match (appdir.and_then(|dir| std::fs::canonicalize(dir).ok()), exe) {
        (Some(appdir), Some(exe)) => exe.starts_with(appdir),
        _ => false,
    }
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
        let digit = |at: usize| bytes.get(at).and_then(|b| char::from(*b).to_digit(16));
        match (bytes[i], digit(i + 1), digit(i + 2)) {
            (b'%', Some(high), Some(low)) => {
                out.push((high * 16 + low) as u8);
                i += 3;
            }
            (byte, ..) => {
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
    // The interface handles paths as text, so a name that isn't UTF-8 can't
    // be opened: the others still are.
    let args = std::env::args_os().skip(1).filter_map(|arg| {
        arg.into_string()
            .map_err(|arg| eprintln!("Phanes: cannot open {arg:?}: its name is not valid UTF-8"))
            .ok()
    });
    let paths = path_args(args)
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
    fn only_its_own_appimage_counts() {
        let dir = std::fs::canonicalize(std::env::temp_dir()).unwrap();
        assert!(runs_from(Some(dir.clone()), Some(dir.join("usr/bin/phanes"))));
        assert!(!runs_from(Some(dir), Some(PathBuf::from("/usr/bin/phanes"))));
        assert!(!runs_from(None, Some(PathBuf::from("/usr/bin/phanes"))));
    }

    #[test]
    fn decodes_file_uris() {
        let path = |arg| uri_path(arg).map(PathBuf::from);
        assert_eq!(path("file:///home/me/My%20Notes/a.md"), Some(PathBuf::from("/home/me/My Notes/a.md")));
        assert_eq!(path("file://localhost/tmp/%C3%A9t%C3%A9.md"), Some(PathBuf::from("/tmp/été.md")));
        assert_eq!(path("file:///tmp/100%zz%2"), Some(PathBuf::from("/tmp/100%zz%2")));
        assert_eq!(path("file:///tmp/100%+5.md"), Some(PathBuf::from("/tmp/100%+5.md")));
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
