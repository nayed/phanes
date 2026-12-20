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

/// Takes `XDG_ACTIVATION_TOKEN` out of the environment, and returns it if
/// GTK won't use it itself. Only while Phanes is single-threaded: it changes
/// the environment.
///
/// GTK 3 uses only `DESKTOP_STARTUP_ID`, and clears it (GTK 4 clears both).
/// KDE on Wayland gives only `XDG_ACTIVATION_TOKEN`, and when the two differ
/// either may be the stale one (`launcher_tokens`): the window then uses it
/// once shown (`use_launch_token`). Programs Phanes starts, like the browser
/// for a link, mustn't inherit it either: used again, or stale already, it
/// does nothing, not even "is ready".
pub fn take_activation_token() -> Option<String> {
    let gtk_uses = env_token("DESKTOP_STARTUP_ID");
    let token = env_token("XDG_ACTIVATION_TOKEN");
    std::env::remove_var("XDG_ACTIVATION_TOKEN");
    token.filter(|token| gtk_uses.as_ref() != Some(token))
}

/// The first window uses the token GTK left (`take_activation_token`) once
/// shown. Only on Wayland, whose token it is (`tokens_to_try`).
#[cfg(target_os = "linux")]
pub fn use_launch_token<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>, token: String) {
    let Ok(gtk_window) = window.gtk_window() else { return };
    if is_wayland(&gtk_window) {
        use_tokens_once_shown(&gtk_window, vec![token]);
    }
}

#[cfg(target_os = "linux")]
fn is_wayland(window: &gtk::ApplicationWindow) -> bool {
    use gtk::glib::prelude::ObjectExt;
    use gtk::prelude::WidgetExt;
    window.display().type_().name() == "GdkWaylandDisplay"
}

/// A launch's token has to reach the compositor, or the window doesn't come
/// forward, and GNOME keeps waiting for that launch: a busy cursor over the
/// whole desktop until it gives up, 15 s later. Not before the window maps:
/// GTK would use it instead of the first launch's own token
/// (`DESKTOP_STARTUP_ID`), which would then be left waiting. Right after,
/// once GTK has used that one.
#[cfg(target_os = "linux")]
fn use_tokens_once_shown(window: &gtk::ApplicationWindow, tokens: Vec<String>) {
    use gtk::prelude::{GtkWindowExt, ObjectExt, WidgetExt};
    if tokens.is_empty() {
        return;
    }
    let handler = std::rc::Rc::new(std::cell::Cell::new(None));
    let this_handler = handler.clone();
    let id = window.connect_map(move |window| {
        for token in &tokens {
            window.set_startup_id(token);
        }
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

/// A token from the environment. A line break would split it in two on its
/// way to the running Phanes (`launcher_tokens`); no real token has one.
fn env_token(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|token| !token.is_empty() && !token.contains('\n'))
}

/// The launcher's token, as sent to the running Phanes, from
/// `DESKTOP_STARTUP_ID` and `XDG_ACTIVATION_TOKEN`. GLib's launchers set both
/// to the same token, X11 ones only the first, KDE's on Wayland only the
/// second. When both are set and differ, one was inherited and is stale, and
/// which can't be told: a GTK 3 terminal clears only `DESKTOP_STARTUP_ID` for
/// the programs it starts, a program that uses `XDG_ACTIVATION_TOKEN` itself
/// may clear only that one. Then both go, `DESKTOP_STARTUP_ID` first, on two
/// lines (one token alone is what Phanes always sent).
fn launcher_tokens(desktop_startup_id: Option<String>, xdg_activation_token: Option<String>) -> String {
    match (desktop_startup_id, xdg_activation_token) {
        (Some(id), Some(token)) if id != token => format!("{id}\n{token}"),
        (id, token) => id.or(token).unwrap_or_default(),
    }
}

/// The tokens a later launch sent (`launcher_tokens`), in the order to try
/// them. A stale one does no harm: GNOME ignores a token it doesn't know, and
/// KWin, which marks the window as wanting attention, clears the mark once a
/// valid one activates it. On X11 only the startup id: GTK would read an old
/// launch time in a stale token and set it on the window, which would then
/// come forward less readily.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn tokens_to_try(sent: &str, wayland: bool) -> Vec<String> {
    let mut tokens: Vec<String> = sent.lines().filter(|token| !token.is_empty()).map(String::from).collect();
    if !wayland {
        tokens.truncate(1);
    }
    tokens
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
    fn activation_tokens() -> String {
        launcher_tokens(env_token("DESKTOP_STARTUP_ID"), env_token("XDG_ACTIVATION_TOKEN"))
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
        proxy.method_call(INTERFACE, METHOD, (json, activation_tokens()))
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
                            Ok((json, tokens)) => {
                                received(&app, &json, tokens);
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

    fn received<R: Runtime>(app: &AppHandle<R>, json: &str, tokens: String) {
        let paths: Vec<LaunchPath> = serde_json::from_str(json).unwrap_or_default();
        if !paths.is_empty() {
            app.state::<OpenRequests>().0.lock().unwrap().push(paths);
            let _ = app.emit(EVENT, ());
        }
        // To the front. GTK only on the main thread. GTK hands each token
        // straight to the compositor. If none is valid, like the one a shell
        // inherits from its terminal, `present` then asks for a token of its
        // own, which GNOME answers with "Phanes is ready" (or nothing, if the
        // window is already in front).
        let app = app.clone();
        let _ = app.clone().run_on_main_thread(move || {
            let Some(window) = app.get_webview_window("main") else { return };
            let Ok(gtk_window) = window.gtk_window() else { return };
            use gtk::prelude::{GtkWindowExt, WidgetExt};
            let tokens = tokens_to_try(&tokens, is_wayland(&gtk_window));
            if !gtk_window.is_visible() {
                // Phanes is starting: the window comes to the front when the
                // frontend shows it.
                use_tokens_once_shown(&gtk_window, tokens);
                return;
            }
            for token in &tokens {
                gtk_window.set_startup_id(token);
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
    fn both_tokens_go_when_they_differ() {
        let token = |s: &str| Some(s.to_string());
        // GLib: the same token in both.
        assert_eq!(launcher_tokens(token("fresh"), token("fresh")), "fresh");
        // One of them stale: an X11 launcher started from a shell that kept an
        // activation token, or KIO started from one that kept a startup id.
        assert_eq!(launcher_tokens(token("id"), token("token")), "id\ntoken");
        // KDE on Wayland.
        assert_eq!(launcher_tokens(None, token("kde")), "kde");
        assert_eq!(launcher_tokens(None, None), "");
    }

    #[test]
    fn x11_tries_only_the_startup_id() {
        assert_eq!(tokens_to_try("id\ntoken", true), ["id", "token"]);
        assert_eq!(tokens_to_try("id\ntoken", false), ["id"]);
        assert_eq!(tokens_to_try("one", false), ["one"]);
        assert!(tokens_to_try("", true).is_empty());
    }
}
