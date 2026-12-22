//! All file access of Phanes: reading, writing, listing, creating, renaming,
//! duplicating, trashing and revealing files; watching folders for changes
//! made outside the app; listing the workspace's markdown files (Go to File);
//! Search in Files; and the git status, read with the system's git. The
//! frontend reaches these only through `src/lib/fs.ts`.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use notify::event::ModifyKind;
use notify::{Event, EventKind, EventKindMask, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

type Result<T> = std::result::Result<T, String>;

/// Names never shown in the workspace tree.
const IGNORED: &[&str] = &[".git", "node_modules"];
const MARKDOWN: &[&str] = &["md", "markdown"];
const IMAGES: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "ico"];

#[derive(Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum EntryKind {
    Directory,
    Markdown,
    Image,
    Other,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    name: String,
    path: String,
    kind: EntryKind,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathInfo {
    exists: bool,
    is_dir: bool,
}

fn err(context: &str, path: &Path, e: io::Error) -> String {
    let what = match e.kind() {
        ErrorKind::NotFound => "not found".to_string(),
        ErrorKind::PermissionDenied => "permission denied".to_string(),
        ErrorKind::AlreadyExists => "already exists".to_string(),
        _ => e.to_string(),
    };
    format!("{context} {}: {what}", path.display())
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn kind_of(path: &Path, is_dir: bool) -> EntryKind {
    if is_dir {
        return EntryKind::Directory;
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if MARKDOWN.contains(&ext.as_str()) {
        EntryKind::Markdown
    } else if IMAGES.contains(&ext.as_str()) {
        EntryKind::Image
    } else {
        EntryKind::Other
    }
}

/// List a folder for the tree: no dotfiles, `.git` or `node_modules`;
/// folders first, then files, each sorted case-insensitively.
#[tauri::command]
pub fn list_dir(path: String) -> Result<Vec<Entry>> {
    let dir = PathBuf::from(&path);
    let read = fs::read_dir(&dir).map_err(|e| err("Cannot list", &dir, e))?;
    let mut entries: Vec<Entry> = read
        .filter_map(|r| r.ok())
        .filter_map(|entry| {
            let name = entry.file_name().to_str()?.to_string();
            if name.starts_with('.') || IGNORED.contains(&name.as_str()) {
                return None;
            }
            let path = entry.path();
            // Follow symlinks so a linked folder shows as a folder.
            let is_dir = fs::metadata(&path).map(|m| m.is_dir()).unwrap_or(false);
            Some(Entry {
                kind: kind_of(&path, is_dir),
                path: path_string(&path),
                name,
            })
        })
        .collect();
    entries.sort_by(|a, b| {
        let a_dir = a.kind == EntryKind::Directory;
        let b_dir = b.kind == EntryKind::Directory;
        b_dir
            .cmp(&a_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(entries)
}

#[tauri::command]
pub fn path_info(path: String) -> PathInfo {
    match fs::metadata(&path) {
        Ok(m) => PathInfo { exists: true, is_dir: m.is_dir() },
        Err(_) => PathInfo { exists: false, is_dir: false },
    }
}

/// Read a UTF-8 text file. A leading byte-order mark is dropped.
#[tauri::command]
pub fn read_text_file(path: String) -> Result<String> {
    let p = Path::new(&path);
    // A FIFO or device named *.md would block or never end (and this runs on
    // the main thread): regular files only, links followed.
    let meta = fs::metadata(p).map_err(|e| err("Cannot open", p, e))?;
    if !meta.is_file() {
        return Err(format!("Cannot open {}: it is not a regular file", p.display()));
    }
    let bytes = fs::read(p).map_err(|e| err("Cannot open", p, e))?;
    let text = String::from_utf8(bytes)
        .map_err(|_| format!("Cannot open {}: it is not UTF-8 text", p.display()))?;
    Ok(text.strip_prefix('\u{feff}').map(str::to_string).unwrap_or(text))
}

/// The user's Vim settings, `~/.config/phanes/vimrc` (docs/VIM.md), or None
/// when there is none.
#[tauri::command]
pub fn read_vimrc<R: Runtime>(app: AppHandle<R>) -> Result<Option<String>> {
    let dir = app.path().config_dir().map_err(|e| e.to_string())?;
    let p = dir.join("phanes").join("vimrc");
    match fs::read_to_string(&p) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(err("Cannot read", &p, e)),
    }
}

/// Write a text file, creating it if needed. Writes in place so permissions,
/// symlinks and hard links of the existing file are kept.
#[tauri::command]
pub fn write_text_file(path: String, contents: String) -> Result<()> {
    let p = Path::new(&path);
    fs::write(p, contents).map_err(|e| err("Cannot save", p, e))
}

/// Create a new empty file. Fails if something already exists at that path.
#[tauri::command]
pub fn create_file(path: String) -> Result<()> {
    let p = Path::new(&path);
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(p)
        .map(|_| ())
        .map_err(|e| err("Cannot create", p, e))
}

#[tauri::command]
pub fn create_dir(path: String) -> Result<()> {
    let p = Path::new(&path);
    fs::create_dir(p).map_err(|e| err("Cannot create", p, e))
}

/// Rename or move a file or folder. Never overwrites an existing item.
#[tauri::command]
pub fn rename_path(from: String, to: String) -> Result<()> {
    let (from, to) = (Path::new(&from), Path::new(&to));
    if from == to {
        return Ok(());
    }
    if let Ok(existing) = to.symlink_metadata() {
        // Only allowed when `to` is the same item (a case-only rename on a
        // case-insensitive file system); never replace another file.
        if !same_file(from, &existing) {
            return Err(format!("Cannot rename: {} already exists", to.display()));
        }
    }
    fs::rename(from, to).map_err(|e| err("Cannot rename", from, e))
}

#[cfg(unix)]
fn same_file(path: &Path, other: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    path.symlink_metadata()
        .map(|m| m.dev() == other.dev() && m.ino() == other.ino())
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn same_file(_path: &Path, _other: &fs::Metadata) -> bool {
    false
}

/// The first free "name copy.ext", "name copy 2.ext"… next to `path`.
fn duplicate_target(path: &Path) -> PathBuf {
    let parent = path.parent().unwrap_or(Path::new("/"));
    let is_dir = path.is_dir();
    let (stem, ext) = if is_dir {
        (path.file_name().unwrap_or_default().to_string_lossy().into_owned(), None)
    } else {
        (
            path.file_stem().unwrap_or_default().to_string_lossy().into_owned(),
            path.extension().map(|e| e.to_string_lossy().into_owned()),
        )
    };
    (1..)
        .map(|n| {
            let base = if n == 1 { format!("{stem} copy") } else { format!("{stem} copy {n}") };
            let name = match &ext {
                Some(ext) => format!("{base}.{ext}"),
                None => base,
            };
            parent.join(name)
        })
        .find(|candidate| candidate.symlink_metadata().is_err())
        .expect("an unused name always exists")
}

/// Copy what's in the folder `from` into `to`, links as links: one may lead
/// nowhere, or back to the folder itself.
fn copy_contents(from: &Path, to: &Path) -> io::Result<()> {
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let (source, target) = (entry.path(), to.join(entry.file_name()));
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            copy_link(&source, &target)?;
        } else if kind.is_dir() {
            fs::create_dir(&target)?;
            copy_contents(&source, &target)?;
        } else {
            fs::copy(&source, &target)?;
        }
    }
    Ok(())
}

#[cfg(unix)]
fn copy_link(from: &Path, to: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(fs::read_link(from)?, to)
}

#[cfg(not(unix))]
fn copy_link(from: &Path, to: &Path) -> io::Result<()> {
    fs::copy(from, to).map(|_| ())
}

/// Copy a file or folder to `to`, which doesn't exist yet. A folder that
/// can't be copied whole leaves nothing behind.
fn copy_item(from: &Path, to: &Path) -> io::Result<()> {
    if !from.is_dir() {
        return fs::copy(from, to).map(|_| ());
    }
    // A link to a folder it is in: the copy would land in what's being copied.
    let parent = fs::canonicalize(to.parent().unwrap_or(Path::new("/")))?;
    if parent.starts_with(fs::canonicalize(from)?) {
        return Err(io::Error::other("it links to a folder that contains it"));
    }
    fs::create_dir(to)?;
    copy_contents(from, to).inspect_err(|_| {
        let _ = fs::remove_dir_all(to);
    })
}

/// Copy a file or folder next to itself and return the new path.
#[tauri::command]
pub fn duplicate_path(path: String) -> Result<String> {
    let from = Path::new(&path);
    let to = duplicate_target(from);
    copy_item(from, &to).map_err(|e| err("Cannot duplicate", from, e))?;
    Ok(path_string(&to))
}

/// Move to the system trash with GIO, as GNOME Files does, so Files can put
/// it back. Never a permanent delete: on a drive with no trash folder, GIO
/// refuses instead of deleting. A link goes to the trash, not what it leads to.
#[tauri::command]
#[cfg(target_os = "linux")]
pub fn trash_path(path: String) -> Result<()> {
    use gtk::gio::prelude::FileExt;
    gtk::gio::File::for_path(&path).trash(gtk::gio::Cancellable::NONE).map_err(|e| {
        // GIO's messages often repeat the path ("Error trashing file …: No
        // such file or directory"): keep only the reason after it.
        let message = e.message();
        let reason = message.split_once(&format!("{path}: ")).map_or(message, |(_, reason)| reason);
        format!("Cannot move {path} to the trash: {reason}")
    })
}

#[tauri::command]
#[cfg(not(target_os = "linux"))]
pub fn trash_path(path: String) -> Result<()> {
    Err(format!("Cannot move {path} to the trash: not supported here"))
}

/// Show the item selected in the file manager.
#[tauri::command]
pub fn reveal_path(path: String) -> Result<()> {
    tauri_plugin_opener::reveal_item_in_dir(&path).map_err(|e| format!("Cannot show {path}: {e}"))
}

/// The most files Go to File lists, and the most folders it looks in: a
/// bigger workspace (a home folder, say) is cut short instead of walked for
/// seconds at every Ctrl+P.
const MAX_FILES: usize = 20_000;
const MAX_DIRS: usize = 10_000;

/// Every markdown file in a folder and its subfolders, for Go to File: the
/// files the tree would show (no dotfiles, `.git` or `node_modules`), sorted.
/// Linked folders are followed only when they lead to a folder inside the
/// workspace. Runs off the main thread: a big workspace takes a moment.
#[tauri::command]
pub async fn list_markdown_files(root: String) -> Result<Vec<String>> {
    tauri::async_runtime::spawn_blocking(move || markdown_files_in(Path::new(&root), MAX_FILES, MAX_DIRS))
        .await
        .map_err(|e| e.to_string())
}

fn markdown_files_in(root: &Path, max_files: usize, max_dirs: usize) -> Vec<String> {
    let mut files = Vec::new();
    let Ok(real_root) = fs::canonicalize(root) else { return files };
    let mut seen = HashSet::new(); // folders already walked, so linked folders can't loop
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        // Each real folder once, and none outside the workspace (through a link).
        let walk = fs::canonicalize(&dir).is_ok_and(|real| real.starts_with(&real_root) && seen.insert(real));
        if !walk {
            continue;
        }
        if seen.len() > max_dirs {
            break;
        }
        let Ok(read) = fs::read_dir(&dir) else { continue };
        for entry in read.filter_map(|r| r.ok()) {
            let Some(name) = entry.file_name().to_str().map(str::to_string) else { continue };
            if name.starts_with('.') || IGNORED.contains(&name.as_str()) {
                continue;
            }
            let path = entry.path();
            let Ok(meta) = fs::metadata(&path) else { continue }; // links followed
            if meta.is_dir() {
                stack.push(path);
            } else if meta.is_file() && kind_of(&path, false) == EntryKind::Markdown {
                // Regular files only: a FIFO or device named *.md is never read.
                files.push(path_string(&path));
                if files.len() >= max_files {
                    files.sort();
                    return files;
                }
            }
        }
    }
    files.sort();
    files
}

/* ---------- Search in files ---------- */

/// The most matching lines a search returns; more are left out (`truncated`).
const MAX_HITS: usize = 2_000;
/// Files bigger than this aren't searched (a markdown file this big is data).
const MAX_SEARCH_BYTES: u64 = 5 * 1024 * 1024;
/// A snippet starts this many characters before the first match on its line
/// (few: the sidebar is narrow, and the match must show)…
const SNIPPET_BEFORE: usize = 16;
/// …and is at most this many characters long.
const SNIPPET_WIDTH: usize = 240;

/// Each search gets a number; a search seeing a newer one stops early.
static SEARCH_RUN: AtomicU64 = AtomicU64::new(0);

/// One matching line. Offsets count UTF-16 units, as JavaScript and CodeMirror do.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    /// 1-based line number.
    line: usize,
    /// The first match, within the whole line: where to put the cursor.
    column: usize,
    length: usize,
    /// The part of the line to show, with "…" where it was cut.
    snippet: String,
    /// The matches within `snippet`, as [start, end).
    ranges: Vec<[usize; 2]>,
}

#[derive(Serialize, Debug)]
pub struct FileHits {
    /// The path as the tree (or the tab) shows it.
    path: String,
    /// Its real path: the same file can be reached through a linked folder.
    real: String,
    hits: Vec<SearchHit>,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct SearchResults {
    files: Vec<FileHits>,
    /// Matching lines found (at most `MAX_HITS`).
    total: usize,
    /// More lines matched than were returned.
    truncated: bool,
    /// A newer search started; these results are partial.
    canceled: bool,
    /// For a one-file search: the real paths it searched, matches or not.
    /// The frontend drops their old results, under whatever path.
    covered: Vec<String>,
}

/// Search the text of every markdown file of the workspace (the files Go to
/// File lists) for `query`, as plain text: case-insensitive unless it has a
/// capital letter. `unsaved` gives the text of open files with unsaved
/// changes, searched instead of what's on disk (and searched even when not on
/// disk yet). With `only`, just those files are searched (one that changed),
/// and an older full search isn't stopped.
#[tauri::command]
pub async fn search_workspace(
    root: String,
    query: String,
    unsaved: HashMap<String, String>,
    only: Option<Vec<String>>,
) -> Result<SearchResults> {
    // Only a full search replaces an older one.
    let run = if only.is_none() {
        SEARCH_RUN.fetch_add(1, Ordering::SeqCst) + 1
    } else {
        0
    };
    tauri::async_runtime::spawn_blocking(move || {
        search_in(Path::new(&root), &query, &unsaved, only.as_deref(), MAX_HITS, &|| {
            run != 0 && SEARCH_RUN.load(Ordering::SeqCst) != run
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Whether a path under `root` is one the tree (and so the search) shows: a
/// markdown file with no hidden or ignored folder on the way.
fn shown_in_tree(root: &Path, path: &Path) -> bool {
    let Ok(relative) = path.strip_prefix(root) else { return false };
    let visible = relative.components().all(|c| {
        let name = c.as_os_str().to_string_lossy();
        !name.starts_with('.') && !IGNORED.contains(&name.as_ref())
    });
    visible && kind_of(path, false) == EntryKind::Markdown
}

/// Whether the full search would read `path`: the tree shows it, and it is
/// really inside the workspace (the walk doesn't follow links out of it). A
/// file not on disk yet (an unsaved new one) is judged by its folder.
fn inside_workspace(root: &Path, real_root: &Path, path: &Path) -> bool {
    if !shown_in_tree(root, path) {
        return false;
    }
    let real = fs::canonicalize(path).ok().or_else(|| path.parent().and_then(|dir| fs::canonicalize(dir).ok()));
    real.is_some_and(|real| real.starts_with(real_root))
}

/// A file's real path (links resolved); for one not on disk yet, its
/// folder's real path and its name.
fn real_path_of(path: &str) -> String {
    let p = Path::new(path);
    if let Ok(real) = fs::canonicalize(p) {
        return path_string(&real);
    }
    match (p.parent().and_then(|dir| fs::canonicalize(dir).ok()), p.file_name()) {
        (Some(dir), Some(name)) => path_string(&dir.join(name)),
        _ => path.to_string(),
    }
}

/// Lines split as CodeMirror splits them (`\r\n`, `\r` or `\n`), so line
/// numbers agree with the editor's.
fn editor_lines(text: &str) -> Vec<&str> {
    let bytes = text.as_bytes();
    let mut lines = Vec::new();
    let (mut start, mut i) = (0, 0);
    while i < bytes.len() {
        match bytes[i] {
            b'\n' => {
                lines.push(&text[start..i]);
                i += 1;
                start = i;
            }
            b'\r' => {
                lines.push(&text[start..i]);
                i += if bytes.get(i + 1) == Some(&b'\n') { 2 } else { 1 };
                start = i;
            }
            _ => i += 1,
        }
    }
    if start < text.len() {
        lines.push(&text[start..]);
    }
    lines
}

fn search_in(
    root: &Path,
    query: &str,
    unsaved: &HashMap<String, String>,
    only: Option<&[String]>,
    max_hits: usize,
    canceled: &dyn Fn() -> bool,
) -> Result<SearchResults> {
    let mut results = SearchResults::default();
    if query.trim().is_empty() {
        return Ok(results);
    }
    let smart_case = !query.chars().any(char::is_uppercase);
    let pattern = regex::RegexBuilder::new(&regex::escape(query))
        .case_insensitive(smart_case)
        .build()
        .map_err(|e| e.to_string())?;
    let Ok(real_root) = fs::canonicalize(root) else { return Ok(results) };
    // One-file refreshes and unsaved tabs follow the walk's rule, so they
    // never add what a full search leaves out.
    let searchable = |path: &str| inside_workspace(root, &real_root, Path::new(path));
    let mut paths: Vec<String> = match only {
        Some(list) => list.iter().filter(|p| searchable(p)).cloned().collect(),
        None => markdown_files_in(root, MAX_FILES, MAX_DIRS),
    };
    if only.is_some() {
        results.covered = paths.iter().map(|p| real_path_of(p)).collect();
    }
    paths.sort_by_cached_key(|p| p.to_lowercase());

    // What to search: each file's path as results show it, and the editor's
    // text for open files with unsaved changes. Such a file reached through a
    // linked folder is found by its real path and shown under the tab's path,
    // once; one not on disk yet (or not reached by the walk) is searched too.
    let unsaved_names: HashSet<&str> = unsaved.keys().filter_map(|p| Path::new(p).file_name()?.to_str()).collect();
    let unsaved_real: HashMap<PathBuf, &String> = unsaved
        .keys()
        .filter_map(|p| fs::canonicalize(p).ok().map(|real| (real, p)))
        .collect();
    let mut used: HashSet<&String> = HashSet::new();
    let mut entries: Vec<(String, Option<&String>)> = Vec::new();
    for path in paths {
        let name = Path::new(&path).file_name().and_then(|n| n.to_str()).unwrap_or_default();
        let tab = match unsaved.get_key_value(&path) {
            Some((key, _)) => Some(key),
            None if unsaved_names.contains(name) => {
                fs::canonicalize(&path).ok().and_then(|real| unsaved_real.get(&real).copied())
            }
            None => None,
        };
        match tab {
            Some(tab_path) if used.insert(tab_path) => entries.push((tab_path.clone(), unsaved.get(tab_path))),
            Some(_) => {} // the same file again, through another link
            None => entries.push((path, None)),
        }
    }
    for (path, text) in unsaved {
        let wanted = only.is_none_or(|list| list.contains(path));
        if wanted && !used.contains(path) && searchable(path) {
            entries.push((path.clone(), Some(text)));
        }
    }

    let mut found: Vec<FileHits> = Vec::new();
    for (shown, given) in entries {
        if canceled() {
            results.canceled = true;
            return Ok(results);
        }
        let read;
        let text = match given {
            Some(text) => text.as_str(),
            None => {
                let Some(text) = read_small_text(Path::new(&shown), MAX_SEARCH_BYTES) else { continue };
                read = text;
                // The editor drops a byte-order mark; columns must match its text.
                read.strip_prefix('\u{feff}').unwrap_or(&read)
            }
        };
        let mut hits = Vec::new();
        for (i, line) in editor_lines(text).into_iter().enumerate() {
            let matches: Vec<(usize, usize)> = pattern.find_iter(line).map(|m| (m.start(), m.end())).collect();
            if matches.is_empty() {
                continue;
            }
            if results.total == max_hits {
                results.truncated = true;
                break;
            }
            results.total += 1;
            hits.push(hit(i + 1, line, &matches));
        }
        if !hits.is_empty() {
            found.push(FileHits { real: real_path_of(&shown), path: shown, hits });
        }
        if results.truncated {
            break;
        }
    }
    found.sort_by_cached_key(|f| f.path.to_lowercase());
    results.files = found;
    Ok(results)
}

/// A regular file's text, if it is UTF-8 and at most `max` bytes. Anything
/// else (a FIFO or device named *.md, which would block or never end; a big
/// or binary file) is None. The read stops at `max + 1` bytes whatever the
/// size said.
fn read_small_text(path: &Path, max: u64) -> Option<String> {
    use std::io::Read;
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > max {
        return None;
    }
    let mut bytes = Vec::new();
    fs::File::open(path).ok()?.take(max + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > max {
        return None;
    }
    String::from_utf8(bytes).ok()
}

/// Length in UTF-16 units.
fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// A matching line: where its first match is, and a snippet around it.
fn hit(line_number: usize, line: &str, matches: &[(usize, usize)]) -> SearchHit {
    let (first_start, first_end) = matches[0];
    // The snippet: from a little before the first match, leading spaces dropped.
    let before = line[..first_start].chars().count().saturating_sub(SNIPPET_BEFORE);
    let mut start = line.char_indices().nth(before).map_or(0, |(b, _)| b);
    start += line[start..first_start].len() - line[start..first_start].trim_start().len();
    // At most SNIPPET_WIDTH characters, but never ending inside the first match.
    let end = line[start..]
        .char_indices()
        .nth(SNIPPET_WIDTH)
        .map_or(line.len(), |(b, _)| start + b)
        .max(first_end);
    // "…" only where text was cut, not just the indentation.
    let prefix = if line[..start].trim().is_empty() { "" } else { "…" };
    let suffix = if end < line.len() { "…" } else { "" };
    let snippet = format!("{prefix}{}{suffix}", &line[start..end]);
    let ranges = matches
        .iter()
        // A match cut by the snippet's end is marked up to the cut.
        .filter(|&&(s, _)| s >= start && s < end)
        .map(|&(s, e)| {
            let from = utf16_len(prefix) + utf16_len(&line[start..s]);
            [from, from + utf16_len(&line[s..e.min(end)])]
        })
        .collect();
    SearchHit {
        line: line_number,
        column: utf16_len(&line[..first_start]),
        length: utf16_len(&line[first_start..first_end]),
        snippet,
        ranges,
    }
}

/* ---------- Git status ---------- */

/// A changed path's state, as the tree tints it.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum GitState {
    Conflicted,
    Modified,
    Renamed,
    Added,
    Untracked,
    Deleted,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GitEntry {
    /// Absolute path.
    path: String,
    state: GitState,
    /// An untracked folder: git lists it instead of each file in it.
    is_dir: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GitRepo {
    /// The repository's top folder.
    top: String,
    /// Its `.git` folder, watched so commits and stages made elsewhere show.
    git_dir: String,
}

/// A folder the tree shows through a link, and where it really is: git
/// reports real paths, which the tree shows under the link.
#[derive(Serialize, Debug, PartialEq)]
pub struct GitAlias {
    shown: String,
    real: String,
}

#[derive(Serialize, Debug)]
pub struct GitStatus {
    /// The workspace's repository, or the repositories inside it.
    repos: Vec<GitRepo>,
    entries: Vec<GitEntry>,
    aliases: Vec<GitAlias>,
}

/// The most repositories read inside a workspace that isn't one.
const MAX_REPOS: usize = 50;

/// Run git in `dir`, its output when it succeeds. `--no-optional-locks`: git
/// status must never rewrite `.git/index`, which Phanes watches (it would
/// report a change, and so run again, in a loop).
fn git(dir: &Path, args: &[&str]) -> Option<Vec<u8>> {
    let out = git_output(dir, args)?;
    out.status.success().then_some(out.stdout)
}

/// How long a git call may take before it's stopped. A repository can make
/// git wait forever (a config include that's a FIFO), and reads never
/// overlap: one hung read would stop the git status for the whole session.
const GIT_TIMEOUT: Duration = Duration::from_secs(10);

/// Run git in `dir` and return its output, whatever its exit code (None if
/// git can't be started or runs past `GIT_TIMEOUT`). `GIT_NO_LAZY_FETCH`: in
/// a partial clone, git would fetch a missing object on the spot, going on
/// the network through the transport the repository's own config names
/// (`core.sshCommand`…); with it, git fails instead, and the status is simply
/// not shown.
fn git_output(dir: &Path, args: &[&str]) -> Option<std::process::Output> {
    git_output_within(dir, args, GIT_TIMEOUT)
}

fn git_output_within(dir: &Path, args: &[&str], limit: Duration) -> Option<std::process::Output> {
    use std::io::Read;
    let mut child = Command::new("git")
        .arg("-C")
        .arg(dir)
        .arg("--no-optional-locks")
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_NO_LAZY_FETCH", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    // Read the output alongside, so a big status can't fill the pipe and stall git.
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = stdout.read_to_end(&mut out);
        out
    });
    let deadline = Instant::now() + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    let stdout = reader.join().ok()?;
    Some(std::process::Output { status, stdout, stderr: Vec::new() })
}

/// The git status of the workspace's files: of its repository, or, when it
/// isn't in one, of the repositories among `dirs` (the folders the tree
/// shows, a `.git` in them). None without any (or without git). Off the main
/// thread: a big repository takes a moment.
#[tauri::command]
pub async fn git_status(root: String, dirs: Vec<String>) -> Result<Option<GitStatus>> {
    tauri::async_runtime::spawn_blocking(move || git_status_of(Path::new(&root), &dirs))
        .await
        .map_err(|e| e.to_string())
}

fn git_status_of(root: &Path, dirs: &[String]) -> Option<GitStatus> {
    let aliases = aliases_of(dirs);
    // Linked folders lead to real folders, which git must look at too.
    let linked: Vec<&str> = aliases.iter().map(|a| a.real.as_str()).collect();
    if let Some((repo, entries)) = repo_status(root, &linked) {
        return Some(GitStatus { repos: vec![repo], entries, aliases });
    }
    // A folder of repositories (~/Code, say): each one the tree shows.
    let mut status = GitStatus { repos: Vec::new(), entries: Vec::new(), aliases };
    for dir in dirs.iter().map(Path::new).filter(|d| d.join(".git").exists()).take(MAX_REPOS) {
        if let Some((repo, entries)) = repo_status(dir, &[]) {
            status.repos.push(repo);
            status.entries.extend(entries);
        }
    }
    (!status.repos.is_empty()).then_some(status)
}

/// The shown folders reached through a link, with their real path.
fn aliases_of(dirs: &[String]) -> Vec<GitAlias> {
    dirs.iter()
        .filter_map(|shown| {
            let real = path_string(&fs::canonicalize(shown).ok()?);
            (real != *shown).then(|| GitAlias { shown: shown.clone(), real })
        })
        .collect()
}

/// One repository's status, for the files under `dir` (its whole or a part)
/// and under the `linked` real folders that are in the same repository.
fn repo_status(dir: &Path, linked: &[&str]) -> Option<(GitRepo, Vec<GitEntry>)> {
    let root = dir;
    let info = String::from_utf8(git(root, &["rev-parse", "--show-toplevel", "--absolute-git-dir"])?).ok()?;
    let mut lines = info.lines();
    let top = lines.next()?.to_string();
    let git_dir = lines.next()?.to_string();
    if runs_repository_programs(root) {
        return None;
    }
    // Only the workspace's part of the repository (`.`, from the workspace),
    // plus the real folders of linked ones inside the repository.
    // Submodules are left alone: each has a config of its own.
    let mut args = vec!["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=all", "--", "."];
    args.extend(linked.iter().filter(|real| Path::new(real).starts_with(&top)).copied());
    let raw = git(root, &args)?;
    let entries = parse_porcelain(&raw, &top);
    Some((GitRepo { top, git_dir }, entries))
}

/// Whether the repository's own config names programs that `git status`
/// would run: an fsmonitor hook, or a clean or process filter. A cloned or
/// downloaded folder chooses that config, so Phanes reads no status for it
/// rather than run them on opening the folder. The user's global and system
/// config are theirs (git-lfs's filters, say) and count as safe, as does
/// `core.fsmonitor = true`, git's built-in watcher. Included files count as
/// the config that includes them (`--show-scope` reads includes).
/// A partial clone (a promisor remote) counts too: it would fetch missing
/// objects through the repository's own transport.
///
/// The settings are read with `-z`: a value can hold newlines (`\n` in a
/// config file), and git runs all of it, so it must be read whole, not line
/// by line. Anything unexpected counts as unsafe.
fn runs_repository_programs(dir: &Path) -> bool {
    let pattern = r"^(core\.fsmonitor|filter\..+\.(clean|process)|extensions\.partialclone|remote\..+\.promisor)$";
    let Some(out) = git_output(dir, &["config", "-z", "--show-scope", "--get-regexp", pattern]) else {
        return false; // no git: no status will be read anyway
    };
    match out.status.code() {
        Some(0) => repository_settings_run_programs(&out.stdout),
        Some(1) => false, // none of these settings anywhere
        _ => true,        // a config git can't read: don't go further
    }
}

/// `git config -z --show-scope --get-regexp` output: records ending in NUL,
/// `scope`, then `key` and its value separated by a newline (no value: no newline).
fn repository_settings_run_programs(raw: &[u8]) -> bool {
    let mut fields = raw.split(|&b| b == 0);
    while let Some(scope) = fields.next() {
        if scope.is_empty() {
            continue; // the end of the output
        }
        let Some(setting) = fields.next() else { return true };
        let setting = String::from_utf8_lossy(setting);
        let (key, value) = setting.split_once('\n').unwrap_or((&setting, ""));
        let repository_own = matches!(scope, b"local" | b"worktree");
        let value = value.to_ascii_lowercase();
        let is_bool = matches!(value.as_str(), "" | "true" | "false" | "yes" | "no" | "on" | "off" | "1" | "0");
        let is_false = matches!(value.as_str(), "false" | "no" | "off" | "0");
        // A partial clone fetches missing objects on its own, through the
        // repository's transport (GIT_NO_LAZY_FETCH stops it only from git 2.45).
        let partial_clone = key == "extensions.partialclone" || (key.ends_with(".promisor") && !is_false);
        if repository_own && (key.starts_with("filter.") || partial_clone || (key == "core.fsmonitor" && !is_bool)) {
            return true;
        }
    }
    false
}

/// `git status --porcelain=v1 -z` output: `XY path` entries separated by NUL,
/// paths relative to the repository's top; a rename is followed by its old
/// path. X is the index (staged), Y the working tree.
fn parse_porcelain(raw: &[u8], top: &str) -> Vec<GitEntry> {
    let mut entries = Vec::new();
    let mut fields = raw.split(|&b| b == 0).filter(|f| !f.is_empty());
    while let Some(field) = fields.next() {
        if field.len() < 4 {
            continue;
        }
        let (x, y) = (field[0], field[1]);
        if matches!(x, b'R' | b'C') || matches!(y, b'R' | b'C') {
            fields.next(); // the old path
        }
        let state = match (x, y) {
            (b'?', b'?') => GitState::Untracked,
            (b'!', b'!') => continue,
            (b'D', b'D') | (b'A', b'A') | (b'U', _) | (_, b'U') => GitState::Conflicted,
            (b'D', _) | (_, b'D') => GitState::Deleted,
            (b'R' | b'C', _) | (_, b'R' | b'C') => GitState::Renamed,
            // A staged new file; or ` A`, a file marked with `git add -N` (intent to add).
            (b'A', _) | (_, b'A') => GitState::Added,
            _ => GitState::Modified, // M or T, staged or not
        };
        let relative = String::from_utf8_lossy(&field[3..]);
        let is_dir = relative.ends_with('/');
        let path = format!("{}/{}", top.trim_end_matches('/'), relative.trim_end_matches('/'));
        entries.push(GitEntry { path, state, is_dir });
    }
    entries
}

/// Make a folder the workspace: check it, return its canonical path, and let
/// the preview load its images through the asset protocol.
#[tauri::command]
pub fn open_workspace<R: Runtime>(app: AppHandle<R>, path: String) -> Result<String> {
    let p = Path::new(&path);
    let canonical = fs::canonicalize(p).map_err(|e| err("Cannot open", p, e))?;
    if !canonical.is_dir() {
        return Err(format!("{} is not a folder", canonical.display()));
    }
    allow_assets(&app, &canonical)?;
    Ok(path_string(&canonical))
}

/// Let the preview load images from a folder (e.g. a file opened outside the workspace).
#[tauri::command]
pub fn allow_asset_dir<R: Runtime>(app: AppHandle<R>, path: String) -> Result<()> {
    allow_assets(&app, Path::new(&path))
}

fn allow_assets<R: Runtime>(app: &AppHandle<R>, dir: &Path) -> Result<()> {
    app.asset_protocol_scope()
        .allow_directory(dir, true)
        .map_err(|e| e.to_string())
}

/* ---------- Watching for outside changes ---------- */

/// Emitted with the paths that changed in the watched folders, one event per
/// burst of changes (`src/state/diskChanges.ts` takes it from there).
const CHANGED_EVENT: &str = "fs-changed";
/// A burst ends after this long without a new change…
const QUIET: Duration = Duration::from_millis(150);
/// …or after this long in all, so a long one (a `git checkout`) still shows up.
const MAX_BURST: Duration = Duration::from_secs(1);

/// The folders being watched, and the watcher, started on first use.
#[derive(Default)]
pub struct Watching(Mutex<Option<Watched>>);

struct Watched {
    watcher: RecommendedWatcher,
    dirs: HashSet<PathBuf>,
}

/// Watch exactly these folders, each without its subfolders: the workspace
/// root, its expanded folders and the folders of open files. Watching only
/// what Phanes shows keeps big trees (`node_modules`) out of it. A folder
/// that can't be watched (gone) is skipped and tried again next time.
#[tauri::command]
pub fn watch_dirs<R: Runtime>(app: AppHandle<R>, watching: State<'_, Watching>, dirs: Vec<String>) -> Result<()> {
    let mut guard = watching.0.lock().map_err(|_| "The file watcher stopped".to_string())?;
    if guard.is_none() {
        let watcher = start_watcher(app).map_err(|e| format!("Cannot watch for changes: {e}"))?;
        *guard = Some(Watched { watcher, dirs: HashSet::new() });
    }
    let Some(watched) = guard.as_mut() else { return Ok(()) };
    let wanted: HashSet<PathBuf> = dirs.into_iter().map(PathBuf::from).collect();
    let gone: Vec<PathBuf> = watched.dirs.difference(&wanted).cloned().collect();
    for dir in gone {
        let _ = watched.watcher.unwatch(&dir);
        watched.dirs.remove(&dir);
    }
    for dir in wanted {
        if !watched.dirs.contains(&dir) && watched.watcher.watch(&dir, RecursiveMode::NonRecursive).is_ok() {
            watched.dirs.insert(dir);
        }
    }
    Ok(())
}

fn start_watcher<R: Runtime>(app: AppHandle<R>) -> notify::Result<RecommendedWatcher> {
    let (tx, rx) = mpsc::channel::<Vec<PathBuf>>();
    let watcher = new_watcher(move |paths| {
        let _ = tx.send(paths);
    })?;
    // Ends when the watcher (and with it the sender) is dropped.
    std::thread::spawn(move || {
        batch_changes(&rx, QUIET, MAX_BURST, |paths| {
            let _ = app.emit(CHANGED_EVENT, paths);
        })
    });
    Ok(watcher)
}

/// A watcher that hands over the paths of each content change.
fn new_watcher(on_change: impl Fn(Vec<PathBuf>) + Send + 'static) -> notify::Result<RecommendedWatcher> {
    // Content and names only: no open/close events, which reading a file
    // after a change would cause again, and no metadata (permissions, times).
    let kinds = EventKindMask::CREATE | EventKindMask::REMOVE | EventKindMask::MODIFY_DATA | EventKindMask::MODIFY_NAME;
    RecommendedWatcher::new(
        move |event: notify::Result<Event>| {
            if let Ok(event) = event {
                if is_content_change(&event.kind) {
                    on_change(event.paths);
                }
            }
        },
        notify::Config::default().with_event_kinds(kinds),
    )
}

/// Whether an event may change what a folder lists or what a file holds.
fn is_content_change(kind: &EventKind) -> bool {
    match kind {
        EventKind::Create(_) | EventKind::Remove(_) | EventKind::Any | EventKind::Other => true,
        EventKind::Modify(modify) => !matches!(modify, ModifyKind::Metadata(_)),
        EventKind::Access(_) => false,
    }
}

/// Gather changes into bursts and hand each burst's paths, without
/// duplicates, to `emit`. Returns when the sending side is gone.
fn batch_changes(rx: &Receiver<Vec<PathBuf>>, quiet: Duration, max: Duration, mut emit: impl FnMut(Vec<String>)) {
    while let Ok(first) = rx.recv() {
        let started = Instant::now();
        let mut paths: BTreeSet<String> = first.iter().map(|p| path_string(p)).collect();
        let mut open = true;
        while started.elapsed() < max {
            match rx.recv_timeout(quiet) {
                Ok(more) => paths.extend(more.iter().map(|p| path_string(p))),
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => {
                    open = false;
                    break;
                }
            }
        }
        emit(paths.into_iter().collect());
        if !open {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{AccessKind, CreateKind, DataChange, MetadataKind, RenameMode};

    fn search_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("phanes-search-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("sub")).unwrap();
        dir
    }

    #[test]
    #[cfg(unix)]
    fn duplicates_a_folder_with_its_links() {
        use std::os::unix::fs::symlink;
        let dir = std::env::temp_dir().join(format!("phanes-duplicate-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let notes = dir.join("notes");
        fs::create_dir_all(notes.join("sub")).unwrap();
        fs::write(notes.join("sub/a.md"), "a").unwrap();
        symlink("me@host.123", notes.join(".#a.md")).unwrap(); // leads nowhere, as Emacs' locks do
        symlink(".", notes.join("self")).unwrap();

        let copy = PathBuf::from(duplicate_path(notes.to_string_lossy().into_owned()).unwrap());
        assert_eq!(copy, dir.join("notes copy"));
        assert_eq!(fs::read_to_string(copy.join("sub/a.md")).unwrap(), "a");
        assert_eq!(fs::read_link(copy.join(".#a.md")).unwrap(), Path::new("me@host.123"));
        assert_eq!(fs::read_link(copy.join("self")).unwrap(), Path::new("."));

        // The link itself can't be copied as a folder: it would hold its own copy.
        assert!(duplicate_path(notes.join("self").to_string_lossy().into_owned()).is_err());
        assert!(!notes.join("self copy").exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn search_finds_lines_with_smart_case_and_unsaved_text() {
        let dir = search_dir("basic");
        fs::write(dir.join("a.md"), "# Plan\r\nsynced scroll and Synced Scroll\nnothing here\n").unwrap();
        fs::write(dir.join("sub/b.md"), "  Indented synced line\n").unwrap();
        fs::write(dir.join("c.txt"), "synced, but not markdown\n").unwrap();
        fs::write(dir.join("open.md"), "old text\n").unwrap();
        let open = path_string(&dir.join("open.md"));
        let unsaved = HashMap::from([(open.clone(), "new synced text".to_string())]);
        let never = || false;

        let r = search_in(&dir, "synced", &unsaved, None, 100, &never).unwrap();
        let found: Vec<(String, Vec<usize>)> = r
            .files
            .iter()
            .map(|f| (f.path.rsplit('/').next().unwrap().to_string(), f.hits.iter().map(|h| h.line).collect()))
            .collect();
        assert_eq!(
            found,
            vec![("a.md".into(), vec![2]), ("open.md".into(), vec![1]), ("b.md".into(), vec![1])]
        );
        assert_eq!(r.total, 3);
        // Both matches on the line, lowercase query: case-insensitive.
        let a = &r.files[0].hits[0];
        assert_eq!((a.column, a.length), (0, 6));
        assert_eq!(a.ranges, vec![[0, 6], [18, 24]]);
        // Leading spaces are dropped from the snippet; the column still counts them.
        let b = &r.files[2].hits[0];
        assert_eq!((b.snippet.as_str(), b.column), ("Indented synced line", 11));
        assert_eq!(b.ranges, vec![[9, 15]]);
        // A capital letter makes it case-sensitive.
        let exact = search_in(&dir, "Synced", &HashMap::new(), None, 100, &never).unwrap();
        assert_eq!(exact.total, 1);
        let hit = &exact.files[0].hits[0];
        assert_eq!(hit.column, 18);
        let [from, to] = hit.ranges[0];
        let snippet: Vec<u16> = hit.snippet.encode_utf16().collect();
        assert_eq!(String::from_utf16(&snippet[from..to]).unwrap(), "Synced");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn search_cuts_long_lines_counts_utf16_and_stops() {
        let dir = search_dir("long");
        let long = format!("{}émoji 😀 target{}", "word ".repeat(30), " tail".repeat(100));
        fs::write(dir.join("a.md"), format!("{long}\n")).unwrap();
        fs::write(dir.join("b.md"), "target\ntarget\ntarget\n").unwrap();
        let never = || false;

        let r = search_in(&dir, "target", &HashMap::new(), None, 100, &never).unwrap();
        let hit = &r.files[0].hits[0];
        assert!(hit.snippet.starts_with('…') && hit.snippet.ends_with('…'));
        let utf16: Vec<u16> = hit.snippet.encode_utf16().collect();
        let [from, to] = hit.ranges[0];
        assert_eq!(String::from_utf16(&utf16[from..to]).unwrap(), "target");
        let line16: Vec<u16> = long.encode_utf16().collect();
        assert_eq!(String::from_utf16(&line16[hit.column..hit.column + hit.length]).unwrap(), "target");

        let capped = search_in(&dir, "target", &HashMap::new(), None, 2, &never).unwrap();
        assert_eq!((capped.total, capped.truncated), (2, true));
        let stopped = search_in(&dir, "target", &HashMap::new(), None, 100, &|| true).unwrap();
        assert!(stopped.canceled && stopped.files.is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn search_follows_the_editor_lines_bom_unsaved_and_links() {
        let dir = search_dir("editor");
        // Old Mac line endings and a byte-order mark, as the editor reads them.
        fs::write(dir.join("mac.md"), "one\rtwo target\rthree").unwrap();
        fs::write(dir.join("bom.md"), "\u{feff}target first").unwrap();
        let never = || false;
        let r = search_in(&dir, "target", &HashMap::new(), None, 100, &never).unwrap();
        let by_name = |r: &SearchResults, name: &str| -> Vec<(usize, usize)> {
            r.files
                .iter()
                .filter(|f| f.path.ends_with(name))
                .flat_map(|f| f.hits.iter().map(|h| (h.line, h.column)))
                .collect()
        };
        assert_eq!(by_name(&r, "/mac.md"), vec![(2, 4)]);
        assert_eq!(by_name(&r, "/bom.md"), vec![(1, 0)]);

        // Unsaved text: a file not on disk yet, and one reached through a link,
        // shown under the tab's path (once).
        let new_file = path_string(&dir.join("sub/new.md"));
        #[cfg(unix)]
        std::os::unix::fs::symlink(dir.join("sub"), dir.join("linked")).unwrap();
        fs::write(dir.join("sub/real.md"), "old").unwrap();
        let via_link = path_string(&dir.join("linked/real.md"));
        let unsaved = HashMap::from([
            (new_file.clone(), "target in a new file".to_string()),
            (via_link.clone(), "target typed in the editor".to_string()),
        ]);
        let r = search_in(&dir, "target", &unsaved, None, 100, &never).unwrap();
        let paths: Vec<&str> = r.files.iter().map(|f| f.path.as_str()).collect();
        assert!(paths.contains(&new_file.as_str()), "{paths:?}");
        assert_eq!(paths.iter().filter(|p| p.ends_with("real.md")).count(), 1, "{paths:?}");
        #[cfg(unix)]
        assert!(paths.contains(&via_link.as_str()), "{paths:?}");

        // Only some files: the others aren't searched.
        let only = vec![path_string(&dir.join("mac.md"))];
        let r = search_in(&dir, "target", &unsaved, Some(&only), 100, &never).unwrap();
        assert_eq!(r.files.len(), 1);
        assert!(r.files[0].path.ends_with("/mac.md"));

        // Spaces alone search nothing.
        assert_eq!(search_in(&dir, "   ", &HashMap::new(), None, 100, &never).unwrap().total, 0);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_match_cut_by_the_snippet_end_is_marked_up_to_the_cut() {
        // "needle" at 0, then a second one across the snippet's end.
        let line = format!("needle {}needle tail", "x".repeat(SNIPPET_WIDTH - 10));
        let second = line[1..].find("needle").unwrap() + 1;
        assert!(second < SNIPPET_WIDTH && second + 6 > SNIPPET_WIDTH, "precondition");
        let h = hit(1, &line, &[(0, 6), (second, second + 6)]);
        assert_eq!(h.ranges.len(), 2, "{:?}", h.ranges);
        let shown: Vec<u16> = h.snippet.encode_utf16().collect();
        let [from, to] = h.ranges[1];
        assert_eq!(String::from_utf16(&shown[from..to]).unwrap(), "nee");
    }

    #[test]
    fn a_match_longer_than_the_snippet_is_still_marked() {
        let long_match = "x".repeat(300);
        let line = format!("before {long_match} after");
        let h = hit(1, &line, &[(7, 307)]);
        assert_eq!(h.ranges.len(), 1);
        let [from, to] = h.ranges[0];
        assert_eq!(to - from, 300);
    }

    #[test]
    fn porcelain_status_is_read_into_states() {
        let raw = b"?? notes/new.md\0 M a.md\0MM b.md\0A  c.md\0R  d.md\0old-d.md\0 D e.md\0UU f.md\0?? drafts/\0 A g.md\0";
        let got: Vec<(String, GitState, bool)> = parse_porcelain(raw, "/repo")
            .into_iter()
            .map(|e| (e.path, e.state, e.is_dir))
            .collect();
        let want = vec![
            ("/repo/notes/new.md", GitState::Untracked, false),
            ("/repo/a.md", GitState::Modified, false),
            ("/repo/b.md", GitState::Modified, false),
            ("/repo/c.md", GitState::Added, false),
            ("/repo/d.md", GitState::Renamed, false),
            ("/repo/e.md", GitState::Deleted, false),
            ("/repo/f.md", GitState::Conflicted, false),
            ("/repo/drafts", GitState::Untracked, true),
            // `git add -N` (intent to add): the A is in the worktree column.
            ("/repo/g.md", GitState::Added, false),
        ];
        let want: Vec<(String, GitState, bool)> = want.into_iter().map(|(p, s, d)| (p.to_string(), s, d)).collect();
        assert_eq!(got, want);
    }

    #[test]
    fn git_status_of_a_real_repository() {
        let dir = std::env::temp_dir().join(format!("phanes-git-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("ws/drafts")).unwrap();
        // The test's own git commands ignore this machine's git config (hooks,
        // templates, signing), so they behave the same everywhere.
        let run = |args: &[&str]| {
            let ok = Command::new("git")
                .arg("-C")
                .arg(&dir)
                .args(["-c", "user.name=Phanes", "-c", "user.email=phanes@example.com"])
                .args(args)
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
            assert!(ok, "git {args:?}");
        };
        if Command::new("git").arg("--version").output().is_err() {
            return; // no git here: nothing to test
        }
        run(&["init", "-q"]);
        fs::write(dir.join("ws/kept.md"), "one").unwrap();
        fs::write(dir.join("ws/edited.md"), "one").unwrap();
        fs::write(dir.join("outside.md"), "one").unwrap();
        run(&["add", "."]);
        run(&["commit", "-q", "--no-verify", "-m", "first"]);
        fs::write(dir.join("ws/edited.md"), "two").unwrap();
        fs::write(dir.join("ws/drafts/new.md"), "new").unwrap();
        fs::write(dir.join("outside.md"), "two").unwrap();
        // A tracked file rewritten unchanged, a second later than the index:
        // a plain `git status` would refresh its stat info into the index.
        std::thread::sleep(Duration::from_millis(1100));
        fs::write(dir.join("ws/kept.md"), "one").unwrap();
        let index = fs::read(dir.join(".git/index")).unwrap();

        let ws = fs::canonicalize(dir.join("ws")).unwrap();
        let status = git_status_of(&ws, &[]).expect("a repository");
        let top = path_string(&fs::canonicalize(&dir).unwrap());
        assert_eq!(status.repos.len(), 1);
        assert_eq!(status.repos[0].top, top);
        assert_eq!(status.repos[0].git_dir, format!("{top}/.git"));
        let mut got: Vec<(String, GitState)> = status.entries.into_iter().map(|e| (e.path, e.state)).collect();
        got.sort_by(|a, b| a.0.cmp(&b.0));
        // Only the workspace's part: outside.md is left out.
        assert_eq!(
            got,
            vec![(format!("{top}/ws/drafts"), GitState::Untracked), (format!("{top}/ws/edited.md"), GitState::Modified)]
        );
        // Phanes' git status didn't rewrite the index (no loop with the watcher)…
        assert_eq!(fs::read(dir.join(".git/index")).unwrap(), index);
        // …where a plain one does: the case above was really exercised.
        run(&["status", "--porcelain"]);
        assert_ne!(fs::read(dir.join(".git/index")).unwrap(), index, "the test no longer makes git want to write");
        // Not a repository: no status.
        let plain = std::env::temp_dir().join(format!("phanes-git-test-plain-{}", std::process::id()));
        fs::create_dir_all(&plain).unwrap();
        assert!(git_status_of(&plain, &[]).is_none());
        // A folder shown through a link: its real path, for git's paths.
        #[cfg(unix)]
        {
            let link = plain.join("linked-ws");
            std::os::unix::fs::symlink(dir.join("ws"), &link).unwrap();
            let status = git_status_of(&ws, &[path_string(&link), path_string(&ws)]).unwrap();
            assert_eq!(status.aliases, vec![GitAlias { shown: path_string(&link), real: path_string(&ws) }]);
            fs::remove_file(&link).unwrap();
            // A link inside the workspace to a folder of the repository outside it:
            // that folder's changes are read too.
            fs::create_dir_all(dir.join("elsewhere")).unwrap();
            fs::write(dir.join("elsewhere/far.md"), "far").unwrap();
            let inside_link = ws.join("far-link");
            std::os::unix::fs::symlink(dir.join("elsewhere"), &inside_link).unwrap();
            let status = git_status_of(&ws, &[path_string(&inside_link)]).unwrap();
            let far = format!("{top}/elsewhere");
            assert!(status.entries.iter().any(|e| e.path == far), "{:?}", status.entries);
            fs::remove_file(&inside_link).unwrap();
        }
        // A folder holding repositories (not one itself): those the tree shows.
        let plain = fs::canonicalize(&plain).unwrap();
        let inner = plain.join("inner");
        fs::create_dir_all(&inner).unwrap();
        fs::create_dir_all(plain.join("other")).unwrap();
        Command::new("git")
            .arg("-C")
            .arg(&inner)
            .args(["init", "-q"])
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .status()
            .unwrap();
        fs::write(inner.join("note.md"), "new").unwrap();
        let shown = [path_string(&inner), path_string(&plain.join("other"))];
        let inside = git_status_of(&plain, &shown).expect("the repository inside");
        assert_eq!(inside.repos.len(), 1);
        assert_eq!(inside.repos[0].top, path_string(&inner));
        let note = path_string(&inner.join("note.md"));
        assert!(inside.entries.iter().any(|e| e.path == note && e.state == GitState::Untracked));
        fs::remove_dir_all(&plain).unwrap();
        fs::remove_dir_all(&dir).unwrap();
    }

    /// Run git in `dir` for a test's setup, ignoring this machine's git config.
    fn setup_git(dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"])
            .args(args)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .stderr(Stdio::null())
            .output()
            .unwrap();
        assert!(out.status.success(), "git {args:?}");
        String::from_utf8(out.stdout).unwrap()
    }

    /// A file reached both directly and through a linked folder is one file:
    /// results carry its real path, and a refresh says which real files it
    /// covered, so the frontend replaces its old results whatever path they
    /// were shown under. (From the pre-release bug hunt: it was listed twice.)
    #[test]
    fn a_linked_file_is_one_file_for_refreshes() {
        let ws = std::env::temp_dir().join(format!("phanes-search-linked-{}", std::process::id()));
        let _ = fs::remove_dir_all(&ws);
        fs::create_dir_all(ws.join("notes")).unwrap();
        let ws = fs::canonicalize(&ws).unwrap();
        fs::write(ws.join("notes/a.md"), "needle on disk\n").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(ws.join("notes"), ws.join("link")).unwrap();
        let never = || false;
        let real = path_string(&ws.join("notes/a.md"));

        let full = search_in(&ws, "needle", &HashMap::new(), None, 100, &never).unwrap();
        let walked = full.files[0].path.clone();
        // The tab is open under the other path, with unsaved text.
        let other = if walked.contains("/link/") { real.clone() } else { path_string(&ws.join("link/a.md")) };
        let unsaved = HashMap::from([(other.clone(), "needle typed in the editor\n".to_string())]);
        let only = vec![other.clone()];
        let refresh = search_in(&ws, "needle", &unsaved, Some(&only), 100, &never).unwrap();
        fs::remove_dir_all(&ws).unwrap();

        assert_eq!(full.files.len(), 1);
        assert_eq!(full.files[0].real, real);
        assert_eq!(refresh.files[0].real, real);
        assert_eq!(refresh.covered, vec![real]);
    }

    /// A one-file refresh searches only what the full search would: a file
    /// behind a link out of the workspace is left out by both. (From the
    /// pre-release bug hunt.)
    #[test]
    fn a_refresh_skips_files_the_full_search_leaves_out() {
        let dir = std::env::temp_dir().join(format!("phanes-search-outside-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let (ws, outside) = (dir.join("ws"), dir.join("outside"));
        fs::create_dir_all(&ws).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let ws = fs::canonicalize(&ws).unwrap();
        fs::write(ws.join("in.md"), "needle inside\n").unwrap();
        fs::write(outside.join("far.md"), "needle far away\n").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, ws.join("out")).unwrap();
        let never = || false;
        let far = path_string(&ws.join("out/far.md"));

        let full = search_in(&ws, "needle", &HashMap::new(), None, 100, &never).unwrap();
        let only = vec![far.clone()];
        let refresh = search_in(&ws, "needle", &HashMap::new(), Some(&only), 100, &never).unwrap();
        // An unsaved tab there isn't searched either.
        let unsaved = HashMap::from([(far.clone(), "needle typed\n".to_string())]);
        let with_tab = search_in(&ws, "needle", &unsaved, None, 100, &never).unwrap();
        fs::remove_dir_all(&dir).unwrap();

        assert!(full.files.iter().all(|f| f.path != far), "precondition: the full search leaves it out");
        assert!(refresh.files.is_empty(), "the refresh found a file the full search leaves out");
        assert!(with_tab.files.iter().all(|f| f.path != far), "an unsaved tab behind the link was searched");
    }

    /// A repository can make git wait forever (a config include that's a
    /// FIFO, which an unpacked archive can hold): git is stopped after its
    /// time limit instead of hanging the status for the rest of the session.
    /// (From the pre-release bug hunt.)
    #[test]
    fn git_is_stopped_after_its_time_limit() {
        if Command::new("git").arg("--version").output().is_err() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("phanes-git-hang-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let dir = fs::canonicalize(&dir).unwrap();
        setup_git(&dir, &["init", "-q"]);
        assert!(Command::new("mkfifo").arg(dir.join(".git/settings")).status().unwrap().success());
        let mut config = fs::read_to_string(dir.join(".git/config")).unwrap();
        config.push_str("[include]\n\tpath = settings\n");
        fs::write(dir.join(".git/config"), config).unwrap();

        let in_thread = dir.clone();
        let result = finishes_within(5, move || git_output_within(&in_thread, &["config", "--list"], Duration::from_secs(1)).is_none());
        // Unblock a git still reading the FIFO, if any, then clean up.
        let writer = dir.join(".git/settings");
        std::thread::spawn(move || drop(fs::OpenOptions::new().write(true).open(writer)));
        std::thread::sleep(Duration::from_millis(50));
        let _ = fs::remove_dir_all(&dir);
        assert_eq!(result, Some(true), "git ran past its time limit (or wasn't stopped)");
    }

    #[test]
    fn an_intent_to_add_file_is_added() {
        if Command::new("git").arg("--version").output().is_err() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("phanes-git-ita-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let dir = fs::canonicalize(&dir).unwrap();
        setup_git(&dir, &["init", "-q"]);
        fs::write(dir.join("a.md"), "one\n").unwrap();
        setup_git(&dir, &["add", "."]);
        setup_git(&dir, &["commit", "-q", "--no-verify", "-m", "a"]);
        fs::write(dir.join("new.md"), "new\n").unwrap();
        setup_git(&dir, &["add", "-N", "new.md"]);
        let status = git_status_of(&dir, &[]).expect("a repository");
        let new = path_string(&dir.join("new.md"));
        let state = status.entries.iter().find(|e| e.path == new).map(|e| e.state);
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(state, Some(GitState::Added));
    }

    /// In a partial clone, `git status` fetches a missing object on the spot
    /// (here: the old side of a staged rename), through the transport the
    /// repository's own config names. Phanes must never let it: no network,
    /// no program of the repository's. (From the pre-release bug hunt.)
    #[test]
    fn git_status_never_fetches_a_missing_object() {
        if Command::new("git").arg("--version").output().is_err() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("phanes-git-lazy-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let repo = dir.join("repo");
        fs::create_dir_all(&repo).unwrap();
        let repo = fs::canonicalize(&repo).unwrap();
        setup_git(&repo, &["init", "-q"]);
        let text: String = (1..=30).map(|i| format!("line {i} of the old note\n")).collect();
        fs::write(repo.join("old.md"), &text).unwrap();
        setup_git(&repo, &["add", "."]);
        setup_git(&repo, &["commit", "-q", "--no-verify", "-m", "a"]);
        // A staged rename with an edit: git compares both sides.
        setup_git(&repo, &["mv", "old.md", "new.md"]);
        fs::write(repo.join("new.md"), format!("{text}one more line\n")).unwrap();
        setup_git(&repo, &["add", "new.md"]);
        // The old side is missing, as in a partial clone.
        let oid = setup_git(&repo, &["rev-parse", "HEAD:old.md"]).trim().to_string();
        fs::remove_file(repo.join(".git/objects").join(&oid[..2]).join(&oid[2..])).unwrap();
        let ran = dir.join("RAN");
        setup_git(&repo, &["config", "remote.origin.url", "ssh://example.invalid/repo.git"]);
        setup_git(&repo, &["config", "remote.origin.promisor", "true"]);
        setup_git(&repo, &["config", "core.sshCommand", &format!("touch '{}' #", ran.display())]);

        let _ = git_status_of(&repo, &[]);
        let ran_it = ran.exists();
        fs::remove_dir_all(&dir).unwrap();
        assert!(!ran_it, "git status fetched, running the repository's core.sshCommand");
    }

    /// Run `f` in a thread; whether it finished within `secs` (a test that
    /// would hang fails instead).
    fn finishes_within<T: Send + 'static>(secs: u64, f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(f());
        });
        rx.recv_timeout(Duration::from_secs(secs)).ok()
    }

    /// A FIFO or a device named `*.md` (a cloned or unpacked folder can hold
    /// one) is never read: reading a FIFO blocks forever, `/dev/zero` never
    /// ends. (From the pre-release bug hunt.)
    #[test]
    fn special_files_named_md_are_never_read() {
        let dir = std::env::temp_dir().join(format!("phanes-special-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let dir = fs::canonicalize(&dir).unwrap();
        fs::write(dir.join("a.md"), "needle\n").unwrap();
        let fifo = dir.join("z.md");
        assert!(Command::new("mkfifo").arg(&fifo).status().unwrap().success(), "mkfifo");
        #[cfg(unix)]
        std::os::unix::fs::symlink("/dev/zero", dir.join("zero.md")).unwrap();

        // Not listed (Go to File), so never searched either.
        let listed: Vec<String> = markdown_files_in(&dir, 100, 100);
        assert_eq!(listed, vec![path_string(&dir.join("a.md"))]);
        // The search finishes, with the real file's match only.
        let root = dir.clone();
        let total = finishes_within(5, move || search_in(&root, "needle", &HashMap::new(), None, 100, &|| false).unwrap().total);
        // …even when asked for them by name (a one-file refresh).
        let root = dir.clone();
        let only = vec![path_string(&fifo), path_string(&dir.join("zero.md"))];
        let named = finishes_within(5, move || search_in(&root, "needle", &HashMap::new(), Some(&only), 100, &|| false).unwrap().total);
        // Opening one in a tab fails at once instead of freezing the app.
        let path = path_string(&fifo);
        let opened = finishes_within(5, move || read_text_file(path).is_err());

        // Unblock whatever might still wait on the FIFO (a detached thread: if
        // nothing waits, it waits instead, until the tests end), then clean up.
        let writer = fifo.clone();
        std::thread::spawn(move || drop(fs::OpenOptions::new().write(true).open(writer)));
        std::thread::sleep(Duration::from_millis(50));
        let _ = fs::remove_dir_all(&dir);
        assert_eq!(total, Some(1), "the search hung on a special file");
        assert_eq!(named, Some(0), "a one-file search hung on a special file");
        assert_eq!(opened, Some(true), "opening a FIFO hung or succeeded");
    }

    #[test]
    fn repository_settings_are_read_whole() {
        // Values with newlines are read whole, and only the repository's own count.
        assert!(repository_settings_run_programs(b"local\0core.fsmonitor\ntrue\ntouch X #\0"));
        assert!(repository_settings_run_programs(b"worktree\0filter.lfs.clean\ngit-lfs clean\0"));
        assert!(repository_settings_run_programs(b"local\0core.fsmonitor\n/hook\0"));
        assert!(!repository_settings_run_programs(b"local\0core.fsmonitor\ntrue\0"));
        assert!(!repository_settings_run_programs(b"local\0core.fsmonitor\0")); // no value: true
        assert!(!repository_settings_run_programs(b"global\0filter.lfs.clean\ngit-lfs clean\0"));
        assert!(!repository_settings_run_programs(b""));
        // A scope without its setting: something's off, refuse.
        assert!(repository_settings_run_programs(b"local"));
        // Partial clones: they would fetch through the repository's own transport.
        assert!(repository_settings_run_programs(b"local\0remote.origin.promisor\ntrue\0"));
        assert!(repository_settings_run_programs(b"local\0extensions.partialclone\norigin\0"));
        assert!(!repository_settings_run_programs(b"local\0remote.origin.promisor\nfalse\0"));
    }

    #[test]
    fn no_status_for_a_repository_whose_config_runs_programs() {
        if Command::new("git").arg("--version").output().is_err() {
            return;
        }
        let base = std::env::temp_dir().join(format!("phanes-git-trust-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let ran = base.join("RAN");
        let hook = base.join("hook.sh");
        fs::create_dir_all(&base).unwrap();
        fs::write(&hook, format!("#!/bin/sh\ntouch '{}'\nexit 1\n", ran.display())).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let repo = |name: &str, config: &[(&str, &str)]| {
            let dir = base.join(name);
            fs::create_dir_all(&dir).unwrap();
            let git_in = |args: &[&str]| {
                Command::new("git")
                    .arg("-C")
                    .arg(&dir)
                    .args(args)
                    .env("GIT_CONFIG_GLOBAL", "/dev/null")
                    .env("GIT_CONFIG_NOSYSTEM", "1")
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()
                    .unwrap();
            };
            git_in(&["init", "-q"]);
            fs::write(dir.join("a.md"), "one").unwrap();
            git_in(&["add", "."]);
            git_in(&["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--no-verify", "-m", "a"]);
            // Then the config, and a tracked file touched: a status would hash it (running a filter).
            fs::write(dir.join(".gitattributes"), "* filter=evil\n").unwrap();
            for (key, value) in config {
                git_in(&["config", key, value]);
            }
            std::thread::sleep(Duration::from_millis(20));
            fs::write(dir.join("a.md"), "one").unwrap();
            fs::canonicalize(&dir).unwrap()
        };
        let hook_cmd = hook.display().to_string();
        let fsmonitor = repo("fsmonitor", &[("core.fsmonitor", &hook_cmd)]);
        let filter = repo("filter", &[("filter.evil.clean", &hook_cmd)]);
        fs::write(base.join("included.cfg"), format!("[core]\n\tfsmonitor = {hook_cmd}\n")).unwrap();
        let included = repo("included", &[("include.path", &base.join("included.cfg").display().to_string())]);
        // A value spread over two lines: its first line reads as a boolean,
        // but git runs the whole value as a command.
        let two_lines = format!("true\n{hook_cmd}");
        let newline = repo("newline", &[("core.fsmonitor", &two_lines)]);
        let plain = repo("plain", &[("core.fsmonitor", "false")]);

        for dir in [&fsmonitor, &filter, &included, &newline] {
            assert!(git_status_of(dir, &[]).is_none(), "{}", dir.display());
        }
        assert!(!ran.exists(), "a repository's program ran");
        // A repository without such settings still gets its status.
        assert!(git_status_of(&plain, &[]).is_some());
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn markdown_files_are_listed_like_the_tree_shows_them() {
        let dir = std::env::temp_dir().join(format!("phanes-list-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        for sub in ["notes/deep", ".hidden", "node_modules/pkg", ".git"] {
            fs::create_dir_all(dir.join(sub)).unwrap();
        }
        for file in [
            "a.md", "b.markdown", "c.txt", "notes/n.md", "notes/deep/d.MD", ".hidden/h.md",
            "node_modules/pkg/readme.md", ".git/x.md", ".dot.md",
        ] {
            fs::write(dir.join(file), "x").unwrap();
        }
        let outside = std::env::temp_dir().join(format!("phanes-list-test-outside-{}", std::process::id()));
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("elsewhere.md"), "x").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&dir, dir.join("notes/loop")).unwrap();
            std::os::unix::fs::symlink(&outside, dir.join("notes/out")).unwrap();
        }

        let found: Vec<String> = markdown_files_in(&dir, 100, 100)
            .into_iter()
            .map(|p| p.strip_prefix(&path_string(&dir)).unwrap().to_string())
            .collect();
        let mut expected = vec!["/a.md", "/b.markdown", "/notes/n.md", "/notes/deep/d.MD"];
        expected.sort();
        assert_eq!(found, expected);
        // Caps: on files, and on folders walked (the root alone holds a.md and b.markdown).
        assert_eq!(markdown_files_in(&dir, 2, 100).len(), 2);
        assert_eq!(markdown_files_in(&dir, 100, 1).len(), 2);
        fs::remove_dir_all(&dir).unwrap();
        fs::remove_dir_all(&outside).unwrap();
    }

    #[test]
    fn content_changes_count_and_access_or_metadata_do_not() {
        assert!(is_content_change(&EventKind::Create(CreateKind::File)));
        assert!(is_content_change(&EventKind::Modify(ModifyKind::Data(DataChange::Any))));
        assert!(is_content_change(&EventKind::Modify(ModifyKind::Name(RenameMode::To))));
        assert!(!is_content_change(&EventKind::Access(AccessKind::Any)));
        assert!(!is_content_change(&EventKind::Modify(ModifyKind::Metadata(MetadataKind::Any))));
    }

    /// What a real watcher on a temporary folder reports within `wait` after `act`.
    fn changes_after(dir: &Path, wait: Duration, act: impl FnOnce()) -> BTreeSet<PathBuf> {
        let (tx, rx) = mpsc::channel();
        let mut watcher = new_watcher(move |paths| {
            let _ = tx.send(paths);
        })
        .unwrap();
        watcher.watch(dir, RecursiveMode::NonRecursive).unwrap();
        act();
        let mut seen = BTreeSet::new();
        let until = Instant::now() + wait;
        while let Some(left) = until.checked_duration_since(Instant::now()) {
            match rx.recv_timeout(left) {
                Ok(paths) => seen.extend(paths),
                Err(_) => break,
            }
        }
        seen
    }

    #[test]
    fn the_real_watcher_sees_saves_but_not_reads_or_subfolders() {
        let dir = std::env::temp_dir().join(format!("phanes-watch-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("sub")).unwrap();
        let file = dir.join("notes.md");
        fs::write(&file, "one").unwrap();
        let wait = Duration::from_millis(400);

        // A plain write, like Phanes' own save.
        assert!(changes_after(&dir, wait, || fs::write(&file, "two").unwrap()).contains(&file));
        // An editor's save: write a temporary file, then rename it over the file.
        let saved = changes_after(&dir, wait, || {
            fs::write(dir.join(".notes.md.tmp"), "three").unwrap();
            fs::rename(dir.join(".notes.md.tmp"), &file).unwrap();
        });
        assert!(saved.contains(&file), "{saved:?}");
        // Reading after a change must not report a change again (no loop).
        assert!(changes_after(&dir, wait, || drop(fs::read_to_string(&file).unwrap())).is_empty());
        // Subfolders aren't watched: the tree watches each listed folder itself.
        assert!(changes_after(&dir, wait, || fs::write(dir.join("sub/other.md"), "x").unwrap()).is_empty());
        // Removing the file.
        assert!(changes_after(&dir, wait, || fs::remove_file(&file).unwrap()).contains(&file));

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_burst_of_changes_is_one_batch_without_duplicates() {
        let (tx, rx) = mpsc::channel();
        let sender = std::thread::spawn(move || {
            tx.send(vec![PathBuf::from("/w/a.md")]).unwrap();
            tx.send(vec![PathBuf::from("/w/a.md"), PathBuf::from("/w/b.md")]).unwrap();
            std::thread::sleep(Duration::from_millis(300));
            tx.send(vec![PathBuf::from("/w/c.md")]).unwrap();
        });
        let mut batches = Vec::new();
        batch_changes(&rx, Duration::from_millis(100), Duration::from_secs(5), |paths| batches.push(paths));
        sender.join().unwrap();
        assert_eq!(batches, vec![vec!["/w/a.md".to_string(), "/w/b.md".to_string()], vec!["/w/c.md".to_string()]]);
    }
}
