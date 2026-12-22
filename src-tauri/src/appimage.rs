//! System programs that Phanes starts from an AppImage get the system's
//! environment, not the AppImage's.
//!
//! The AppImage runs Phanes with its bundled libraries first in line
//! (`LD_LIBRARY_PATH`, `PATH`, `GTK_PATH`, `GSETTINGS_SCHEMA_DIR`…). Phanes
//! and its bundled WebKit need that, so it can't be undone for Phanes itself
//! (nor can the working directory change: WebKit finds its helpers relative
//! to it). But child processes inherit it too, and a program from the
//! system, like zenity (the file dialog when there is no desktop portal),
//! then loads the bundled, older libraries and fails without a word: on
//! Fedora, Ctrl+O did nothing.
//!
//! So in an AppImage, Phanes puts small wrappers for those programs first on
//! its PATH: each removes the AppImage's variables and starts the system's
//! own program.
//!
//! An AppImage is also a lone file: nothing tells the desktop which icon and
//! name go with its window, so KDE's title bar and task bar show a generic
//! icon. On each start Phanes therefore keeps a launcher for itself in the
//! user's data folder (`Phanes.desktop` and its icon), unless Phanes is also
//! installed from a package or the user wrote a launcher of their own. Once
//! a package is installed, any Phanes (packaged or AppImage) removes that
//! launcher: in the user's folder it would hide the package's.

use std::path::{Path, PathBuf};

/// Programs from the system that Phanes (through its libraries) starts.
const WRAPPED: &[&str] = &["zenity", "xdg-open", "git"];

/// Variables the AppImage sets for its bundled libraries, removed for them.
/// PATH and XDG_DATA_DIRS are kept without the AppImage's entries instead.
const APPIMAGE_VARS: &[&str] = &[
    "LD_LIBRARY_PATH",
    "GTK_DATA_PREFIX",
    "GTK_EXE_PREFIX",
    "GTK_PATH",
    "GTK_THEME",
    "GTK_IM_MODULE_FILE",
    "GDK_PIXBUF_MODULE_FILE",
    "GIO_MODULE_DIR",
    "GI_TYPELIB_PATH",
    "GSETTINGS_SCHEMA_DIR",
    "GST_PLUGIN_SYSTEM_PATH",
    "GST_PLUGIN_SYSTEM_PATH_1_0",
    "PYTHONHOME",
    "PYTHONPATH",
    "PERLLIB",
    "QT_PLUGIN_PATH",
    "APPDIR",
    "APPIMAGE",
    "ARGV0",
    "OWD",
];

/// Must run first thing in `main`, before any thread starts: it changes PATH.
pub fn isolate_system_programs() {
    #[cfg(target_os = "linux")]
    if let Err(err) = install() {
        eprintln!("Phanes: could not set up the AppImage program wrappers: {err}");
    }
}

#[cfg(target_os = "linux")]
fn install() -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;

    let appimage = match (std::env::var_os("APPDIR"), std::env::var_os("APPIMAGE")) {
        (Some(appdir), Some(appimage)) => Some((PathBuf::from(appdir), PathBuf::from(appimage))),
        _ => None,
    };
    update_launcher(appimage.as_ref().map(|(appdir, appimage)| (appdir.as_path(), appimage.as_path())));
    let Some((appdir, _)) = appimage else {
        return Ok(()); // Not running as an AppImage.
    };
    let base = std::env::var_os("XDG_RUNTIME_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    remove_stale(&base);
    let dir = base.join(format!("phanes-{}", std::process::id()));
    std::fs::create_dir_all(&dir)?;

    let path = outside(&appdir, "PATH");
    let data_dirs = outside(&appdir, "XDG_DATA_DIRS");
    for program in WRAPPED {
        let mut script = String::from("#!/bin/sh\n# Written by Phanes: run the system's program with the system's environment.\nexec env");
        for var in APPIMAGE_VARS {
            script.push_str(&format!(" -u {var}"));
        }
        if data_dirs.is_empty() {
            script.push_str(" -u XDG_DATA_DIRS");
        } else {
            script.push_str(&format!(" XDG_DATA_DIRS={}", quote(&data_dirs)));
        }
        // The system PATH no longer contains this directory, so `env` finds
        // the real program, not this wrapper.
        script.push_str(&format!(" PATH={} {program} \"$@\"\n", quote(&path)));
        let file = dir.join(program);
        std::fs::write(&file, script)?;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755))?;
    }

    let current = std::env::var("PATH").unwrap_or_default();
    std::env::set_var("PATH", format!("{}:{current}", dir.display()));
    Ok(())
}

/// The launcher's file name: the window's app id (`glib::set_prgname` in
/// lib.rs) plus `.desktop`, which is how a desktop finds a window's icon.
const LAUNCHER: &str = "Phanes.desktop";
const ICON: &str = "icons/hicolor/scalable/apps/io.nayed.Phanes.svg";
/// Marks a launcher as written by Phanes, so it is only ever Phanes' own
/// that gets rewritten.
const LAUNCHER_MARK: &str = "X-Phanes-AppImage=true";

/// Keep a launcher for this AppImage (`appdir`, `appimage`) in the user's
/// data folder, or remove the one an AppImage wrote once Phanes is installed
/// from a package. Failing is harmless (the window only keeps a generic
/// icon), so errors are dropped.
#[cfg(target_os = "linux")]
fn update_launcher(appimage: Option<(&Path, &Path)>) {
    let Some(data_home) = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")))
    else {
        return;
    };
    let mut system_dirs = match appimage {
        Some((appdir, _)) => outside(appdir, "XDG_DATA_DIRS"),
        None => std::env::var("XDG_DATA_DIRS").unwrap_or_default(),
    };
    if system_dirs.is_empty() {
        system_dirs = String::from("/usr/local/share:/usr/share");
    }
    keep_launcher(&data_home, &system_dirs, appimage);
}

fn keep_launcher(data_home: &Path, system_dirs: &str, appimage: Option<(&Path, &Path)>) {
    let launcher = data_home.join("applications").join(LAUNCHER);
    let icon = data_home.join(ICON);
    let existing = std::fs::read_to_string(&launcher).ok();
    let ours = existing.as_ref().is_some_and(|text| text.contains(LAUNCHER_MARK));

    // Installed from a package as well: that launcher does the job. An
    // AppImage's would hide it (the user's folder comes first), with an Exec
    // that may no longer exist. The list may name the user's own folder too,
    // spelled differently (through a link, like /home to /var/home): its
    // launcher isn't a package's.
    let own = std::fs::canonicalize(&launcher).ok();
    let installed = system_dirs
        .split(':')
        .map(Path::new)
        .filter(|dir| dir.is_absolute()) // As the XDG spec says: others are ignored.
        .map(|dir| dir.join("applications").join(LAUNCHER))
        .any(|other| other.exists() && std::fs::canonicalize(&other).ok() != own);
    if installed {
        if ours {
            let _ = std::fs::remove_file(&launcher);
            let _ = std::fs::remove_file(&icon);
        }
        return;
    }

    let Some((appdir, appimage)) = appimage else { return };
    if existing.is_some() && !ours {
        return; // The user's own.
    }
    let Ok(template) = std::fs::read_to_string(appdir.join("usr/share/applications").join(LAUNCHER)) else {
        return;
    };
    let Some(entry) = launcher_entry(&template, appimage) else { return };
    if existing.as_deref() != Some(entry.as_str()) {
        if let Some(dir) = launcher.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(&launcher, entry);
    }

    let Ok(bundled) = std::fs::read(appdir.join("usr/share").join(ICON)) else { return };
    if std::fs::read(&icon).ok().as_deref() != Some(bundled.as_slice()) {
        if let Some(dir) = icon.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(&icon, bundled);
    }
}

/// The bundled launcher, pointed at the AppImage file. `TryExec` makes
/// desktops hide it once that file is moved or deleted.
fn launcher_entry(template: &str, appimage: &Path) -> Option<String> {
    let path = appimage.to_str().filter(|path| !path.contains('\n'))?;
    // Quoting of the Desktop Entry Specification's Exec key.
    let mut quoted = String::new();
    for c in path.chars() {
        match c {
            '"' | '`' | '$' | '\\' => {
                quoted.push('\\');
                quoted.push(c);
            }
            '%' => quoted.push_str("%%"),
            _ => quoted.push(c),
        }
    }
    // Then the file format's own escaping: a backslash in any value is doubled.
    let escaped = |value: &str| value.replace('\\', r"\\");
    let (exec, try_exec) = (escaped(&quoted), escaped(path));
    let mut entry = String::new();
    for line in template.lines() {
        if line.starts_with("Exec=") {
            entry.push_str(&format!("Exec=\"{exec}\" %F\nTryExec={try_exec}\n{LAUNCHER_MARK}\n"));
        } else if !line.starts_with("TryExec=") {
            entry.push_str(line);
            entry.push('\n');
        }
    }
    entry.contains(LAUNCHER_MARK).then_some(entry)
}

/// Remove the wrapper folders of Phanes instances that are no longer running.
#[cfg(target_os = "linux")]
fn remove_stale(base: &Path) {
    let Ok(entries) = std::fs::read_dir(base) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(pid) = name.to_str().and_then(|n| n.strip_prefix("phanes-")) else { continue };
        if pid.parse::<u32>().is_ok() && !Path::new("/proc").join(pid).exists() {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// A colon-separated variable without the entries inside the AppImage.
fn outside(appdir: &Path, var: &str) -> String {
    without_appdir(appdir, &std::env::var(var).unwrap_or_default())
}

fn without_appdir(appdir: &Path, list: &str) -> String {
    list.split(':')
        .filter(|entry| !entry.is_empty() && !Path::new(entry).starts_with(appdir))
        .collect::<Vec<_>>()
        .join(":")
}

/// Quote for /bin/sh.
fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', r"'\''"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quote_survives_single_quotes() {
        assert_eq!(quote("/a b/it's"), r"'/a b/it'\''s'");
    }

    #[test]
    fn launcher_points_at_the_appimage() {
        let template = "[Desktop Entry]\nName=Phanes\nExec=phanes %F\nIcon=io.nayed.Phanes\n";
        let entry = launcher_entry(template, Path::new("/home/me/My Apps/Phanes $1.AppImage")).unwrap();
        assert_eq!(
            entry,
            "[Desktop Entry]\nName=Phanes\nExec=\"/home/me/My Apps/Phanes \\\\$1.AppImage\" %F\n\
             TryExec=/home/me/My Apps/Phanes $1.AppImage\nX-Phanes-AppImage=true\nIcon=io.nayed.Phanes\n"
        );
        let entry = launcher_entry(template, Path::new(r"/a\b.AppImage")).unwrap();
        assert!(entry.contains("Exec=\"/a\\\\\\\\b.AppImage\" %F\nTryExec=/a\\\\b.AppImage\n"), "{entry}");
        assert!(launcher_entry("[Desktop Entry]\nName=Phanes\n", Path::new("/a")).is_none());
    }

    #[test]
    #[cfg(unix)]
    fn a_package_launcher_replaces_the_appimage_one() {
        let root = std::env::temp_dir().join(format!("phanes-launcher-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, system, appdir) = (root.join("home"), root.join("usr/share"), root.join("appdir"));
        let launcher = home.join("applications").join(LAUNCHER);
        let icon = home.join(ICON);
        let write = |path: &Path, text: &str| {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        };
        write(&appdir.join("usr/share/applications").join(LAUNCHER), "[Desktop Entry]\nName=Phanes\nExec=phanes %F\n");
        write(&appdir.join("usr/share").join(ICON), "<svg/>");
        let appimage = Some((appdir.as_path(), Path::new("/apps/Phanes.AppImage")));
        let system_dirs = system.to_str().unwrap();

        // An AppImage alone keeps a launcher for itself.
        keep_launcher(&home, system_dirs, appimage);
        assert!(std::fs::read_to_string(&launcher).unwrap().contains(LAUNCHER_MARK));
        assert!(icon.exists());

        // Without a package, a Phanes that isn't an AppImage leaves it.
        keep_launcher(&home, system_dirs, None);
        assert!(launcher.exists());

        // Once a package is installed, any Phanes removes it, and the AppImage
        // doesn't write it again.
        write(&system.join("applications").join(LAUNCHER), "[Desktop Entry]\nName=Phanes\n");
        keep_launcher(&home, system_dirs, None);
        assert!(!launcher.exists() && !icon.exists());
        keep_launcher(&home, system_dirs, appimage);
        assert!(!launcher.exists());

        // A launcher the user wrote stays.
        write(&launcher, "[Desktop Entry]\nName=My Phanes\n");
        keep_launcher(&home, system_dirs, None);
        keep_launcher(&home, system_dirs, appimage);
        assert_eq!(std::fs::read_to_string(&launcher).unwrap(), "[Desktop Entry]\nName=My Phanes\n");

        // The list names the user's own folder through a link: still no
        // package, so the AppImage's launcher stays, start after start.
        std::fs::remove_file(&launcher).unwrap();
        let linked = root.join("linked-home");
        std::os::unix::fs::symlink(&home, &linked).unwrap();
        let only_home = linked.to_str().unwrap();
        for _ in 0..2 {
            keep_launcher(&home, only_home, appimage);
            assert!(std::fs::read_to_string(&launcher).unwrap().contains(LAUNCHER_MARK));
            keep_launcher(&home, only_home, None);
            assert!(launcher.exists() && icon.exists());
        }

        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn appimage_entries_are_dropped() {
        let appdir = Path::new("/tmp/.mount_PhanesX");
        let path = "/tmp/.mount_PhanesX/usr/bin/:/tmp/.mount_PhanesX//usr/sbin::/usr/local/bin:/usr/bin";
        assert_eq!(without_appdir(appdir, path), "/usr/local/bin:/usr/bin");
        // A sibling mount whose name starts the same is not inside it.
        assert_eq!(without_appdir(appdir, "/tmp/.mount_PhanesXY/usr/bin"), "/tmp/.mount_PhanesXY/usr/bin");
    }
}
