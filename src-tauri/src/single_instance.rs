//! One Phanes per session: `phanes notes.md` while Phanes is running opens
//! the file in the window already there, like GNOME's own apps.
//!
//! The first Phanes owns a name on the session bus. A later one finds it
//! taken, sends its paths (already resolved by `cli.rs`, against the
//! directory it was started from: an AppImage's working directory is its own
//! mount, so the receiving side couldn't resolve them) and the launcher's
//! activation token, then exits before opening a window.
//!
//! The running Phanes queues the paths and tells the frontend
//! (`open-requests`), which takes them with `take_open_requests`: a request
//! that comes while the frontend is still starting waits in the queue.
//!
//! A Phanes that is quitting turns launches away: the later one waits for it
//! to exit, which frees the name, and takes its place.
//!
//! No session bus, or a bus that misbehaves: every Phanes runs on its own,
//! as before.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

#[cfg(target_os = "linux")]
use crate::cli::LaunchPath;
use crate::cli::LaunchArgs;

/// Paths sent by later launches, not yet taken by the frontend.
#[derive(Default)]
pub struct OpenRequests(Mutex<Vec<Vec<crate::cli::LaunchPath>>>);

pub const EVENT: &str = "open-requests";

/// What the launch turned out to be.
pub enum Instance {
    /// The first Phanes: serve the bus name with `serve` once the app runs.
    #[cfg(target_os = "linux")]
    First(dbus::blocking::Connection),
    /// Another Phanes took the paths: exit.
    Forwarded,
    /// No bus to share: run on its own.
    Alone,
}

/// Takes `XDG_ACTIVATION_TOKEN` out of the environment, and returns the
/// launcher's token if GTK won't use it itself. Only while Phanes is
/// single-threaded: it changes the environment.
///
/// GTK 3 uses only `DESKTOP_STARTUP_ID`, and clears it (GTK 4 clears both).
/// KDE on Wayland gives only `XDG_ACTIVATION_TOKEN`: the window uses it once
/// shown (`use_launch_token`). Programs Phanes starts, like the browser for a
/// link, mustn't inherit it either: used again, or stale already, it does
/// nothing, not even "is ready".
pub fn take_activation_token() -> Option<String> {
    let gtk_has_one = env_token("DESKTOP_STARTUP_ID").is_some();
    let token = env_token("XDG_ACTIVATION_TOKEN");
    std::env::remove_var("XDG_ACTIVATION_TOKEN");
    token.filter(|_| !gtk_has_one)
}

/// The first window uses the token GTK left (`take_activation_token`) once
/// shown. Only on Wayland, whose token it is: on X11 GTK would read an old
/// launch time in it, and focus later windows less readily.
#[cfg(target_os = "linux")]
pub fn use_launch_token<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>, token: String) {
    use gtk::glib::prelude::ObjectExt;
    use gtk::prelude::WidgetExt;
    let Ok(gtk_window) = window.gtk_window() else { return };
    if gtk_window.display().type_().name() == "GdkWaylandDisplay" {
        use_token_once_shown(&gtk_window, token);
    }
}

/// A launch's token has to reach the compositor, or the window doesn't come
/// forward, and GNOME keeps waiting for that launch: a busy cursor over the
/// whole desktop until it gives up, 15 s later. Not before the window maps:
/// GTK would use it instead of the first launch's own token
/// (`DESKTOP_STARTUP_ID`), which would then be left waiting. Right after,
/// once GTK has used that one.
#[cfg(target_os = "linux")]
fn use_token_once_shown(window: &gtk::ApplicationWindow, token: String) {
    use gtk::prelude::{GtkWindowExt, ObjectExt, WidgetExt};
    if token.is_empty() {
        return;
    }
    let handler = std::rc::Rc::new(std::cell::Cell::new(None));
    let this_handler = handler.clone();
    let id = window.connect_map(move |window| {
        window.set_startup_id(&token);
        if let Some(id) = this_handler.take() {
            window.disconnect(id);
        }
    });
    handler.set(Some(id));
}

/// Set once the frontend has decided to quit: its window is about to close,
/// so paths handed to it now would be lost.
static QUITTING: AtomicBool = AtomicBool::new(false);

/// The frontend is quitting (or, if closing failed, no longer is).
#[tauri::command]
pub fn set_quitting(quitting: bool) {
    QUITTING.store(quitting, Ordering::SeqCst);
}

fn env_token(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|token| !token.is_empty())
}

/// The launcher's token, from `DESKTOP_STARTUP_ID` and `XDG_ACTIVATION_TOKEN`.
/// GLib's launchers set both to the same token, X11 ones only the first, KDE
/// on Wayland only the second. An `XDG_ACTIVATION_TOKEN` beside a different
/// `DESKTOP_STARTUP_ID` was inherited and is stale: GTK 3 programs, like a
/// terminal, clear only `DESKTOP_STARTUP_ID` for the programs they start.
fn launcher_token(desktop_startup_id: Option<String>, xdg_activation_token: Option<String>) -> Option<String> {
    desktop_startup_id.or(xdg_activation_token)
}

/// The frontend's share of the queue: everything sent since it last asked.
#[tauri::command]
pub fn take_open_requests(requests: tauri::State<'_, OpenRequests>) -> Vec<Vec<crate::cli::LaunchPath>> {
    std::mem::take(&mut *requests.0.lock().unwrap())
}

#[cfg(not(target_os = "linux"))]
pub fn claim(_args: &LaunchArgs) -> Instance {
    Instance::Alone
}

#[cfg(target_os = "linux")]
mod bus {
    use super::*;
    use dbus::blocking::Connection;
    use dbus::channel::MatchingReceiver;
    use dbus::message::MatchRule;
    use dbus::Message;
    use std::time::{Duration, Instant};
    use tauri::{AppHandle, Emitter, Manager, Runtime};

    /// A development build (`tauri dev`) has a name of its own, so it never
    /// hands its paths to an installed Phanes, nor takes theirs.
    const NAME: &str = if cfg!(debug_assertions) { "io.nayed.Phanes.Dev.Instance" } else { "io.nayed.Phanes.Instance" };
    const PATH: &str = "/io/nayed/Phanes/Instance";
    const INTERFACE: &str = "io.nayed.Phanes.Instance";
    const METHOD: &str = "Open";
    /// The answer of a Phanes that is quitting.
    const QUITTING_ERROR: &str = "io.nayed.Phanes.Error.Quitting";

    /// The token the launcher (GNOME Shell, Files) gave this process, which
    /// lets the running window come to the front on Wayland (or on X11).
    /// GNOME's launchers only give one to an app whose launcher says
    /// `StartupNotify=true` (`src-tauri/linux/phanes.desktop`).
    fn activation_token() -> String {
        launcher_token(env_token("DESKTOP_STARTUP_ID"), env_token("XDG_ACTIVATION_TOKEN")).unwrap_or_default()
    }

    pub fn claim(args: &LaunchArgs) -> Instance {
        let Ok(conn) = Connection::new_session() else { return Instance::Alone };
        // A Phanes that is quitting is gone within moments.
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            // Not queued: if another Phanes has the name, this one is second.
            match conn.request_name(NAME, false, false, true) {
                Ok(dbus::blocking::stdintf::org_freedesktop_dbus::RequestNameReply::PrimaryOwner) => {
                    return Instance::First(conn)
                }
                Ok(_) => match forward(&conn, &args.0) {
                    Ok(()) => return Instance::Forwarded,
                    Err(err) if leaving(&err) && Instant::now() < deadline => {
                        std::thread::sleep(Duration::from_millis(50));
                    }
                    Err(err) => {
                        // The other Phanes is stuck or quitting: better a second window than none.
                        eprintln!("Phanes: cannot reach the running Phanes, opening a new window: {err}");
                        return Instance::Alone;
                    }
                },
                Err(_) => return Instance::Alone,
            }
        }
    }

    /// The running Phanes is quitting, or is already gone: the name is free,
    /// or soon will be. (A Phanes that doesn't answer at all times out after
    /// the deadline.)
    fn leaving(err: &dbus::Error) -> bool {
        matches!(
            err.name(),
            Some(QUITTING_ERROR | "org.freedesktop.DBus.Error.NoReply" | "org.freedesktop.DBus.Error.ServiceUnknown" | "org.freedesktop.DBus.Error.NameHasNoOwner")
        )
    }

    fn forward(conn: &Connection, paths: &[LaunchPath]) -> Result<(), dbus::Error> {
        let json = serde_json::to_string(paths).unwrap_or_else(|_| "[]".into());
        // Long enough for a Phanes that is itself still starting.
        let proxy = conn.with_proxy(NAME, PATH, Duration::from_secs(20));
        proxy.method_call(INTERFACE, METHOD, (json, activation_token()))
    }

    /// Answer later launches, on a thread of its own, for as long as Phanes runs.
    pub fn serve<R: Runtime>(conn: Connection, app: AppHandle<R>) {
        std::thread::spawn(move || {
            conn.start_receive(
                MatchRule::new_method_call(),
                Box::new(move |msg: Message, conn: &Connection| {
                    let reply = if msg.interface().as_deref() == Some(INTERFACE) && msg.member().as_deref() == Some(METHOD) {
                        match msg.read2::<String, String>() {
                            Ok(_) if QUITTING.load(Ordering::SeqCst) => {
                                msg.error(&QUITTING_ERROR.into(), c"Phanes is quitting")
                            }
                            Ok((json, token)) => {
                                received(&app, &json, token);
                                msg.method_return()
                            }
                            Err(err) => msg.error(&"org.freedesktop.DBus.Error.InvalidArgs".into(), &std::ffi::CString::new(err.to_string()).unwrap_or_default()),
                        }
                    } else {
                        msg.error(&"org.freedesktop.DBus.Error.UnknownMethod".into(), c"Unknown method")
                    };
                    let _ = dbus::channel::Sender::send(conn, reply);
                    true
                }),
            );
            loop {
                if conn.process(Duration::from_secs(3600)).is_err() {
                    return;
                }
            }
        });
    }

    fn received<R: Runtime>(app: &AppHandle<R>, json: &str, token: String) {
        let paths: Vec<LaunchPath> = serde_json::from_str(json).unwrap_or_default();
        if !paths.is_empty() {
            app.state::<OpenRequests>().0.lock().unwrap().push(paths);
            let _ = app.emit(EVENT, ());
        }
        // To the front. GTK only on the main thread. GTK hands the token
        // straight to the compositor. One that's no longer valid, like the
        // one a shell inherits from its terminal, does nothing: `present` then
        // asks for a token of its own, which GNOME answers with "Phanes is
        // ready" (or nothing, if the window is already in front).
        let app = app.clone();
        let _ = app.clone().run_on_main_thread(move || {
            let Some(window) = app.get_webview_window("main") else { return };
            let Ok(gtk_window) = window.gtk_window() else { return };
            use gtk::prelude::{GtkWindowExt, WidgetExt};
            if !gtk_window.is_visible() {
                // Phanes is starting: the window comes to the front when the
                // frontend shows it.
                use_token_once_shown(&gtk_window, token);
                return;
            }
            if !token.is_empty() {
                gtk_window.set_startup_id(&token);
            }
            gtk_window.present();
        });
    }
}

#[cfg(target_os = "linux")]
pub use bus::{claim, serve};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fresh_startup_id_beats_a_stale_activation_token() {
        let token = |s: &str| Some(s.to_string());
        // GLib: the same token in both.
        assert_eq!(launcher_token(token("fresh"), token("fresh")), token("fresh"));
        // An X11 launcher, started from a shell that kept a stale token.
        assert_eq!(launcher_token(token("fresh"), token("stale")), token("fresh"));
        // KDE on Wayland.
        assert_eq!(launcher_token(None, token("kde")), token("kde"));
        assert_eq!(launcher_token(None, None), None);
    }
}
