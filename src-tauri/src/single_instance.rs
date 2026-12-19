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
//! No session bus, or a bus that misbehaves: every Phanes runs on its own,
//! as before.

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
    use std::time::Duration;
    use tauri::{AppHandle, Emitter, Manager, Runtime};

    /// A development build (`tauri dev`) has a name of its own, so it never
    /// hands its paths to an installed Phanes, nor takes theirs.
    const NAME: &str = if cfg!(debug_assertions) { "io.nayed.Phanes.Dev.Instance" } else { "io.nayed.Phanes.Instance" };
    const PATH: &str = "/io/nayed/Phanes/Instance";
    const INTERFACE: &str = "io.nayed.Phanes.Instance";
    const METHOD: &str = "Open";

    /// The token the launcher (GNOME Shell, Files) gave this process, which
    /// lets the running window come to the front on Wayland (or on X11).
    fn activation_token() -> String {
        std::env::var("XDG_ACTIVATION_TOKEN")
            .or_else(|_| std::env::var("DESKTOP_STARTUP_ID"))
            .unwrap_or_default()
    }

    pub fn claim(args: &LaunchArgs) -> Instance {
        let Ok(conn) = Connection::new_session() else { return Instance::Alone };
        // Not queued: if another Phanes has the name, this one is second.
        match conn.request_name(NAME, false, false, true) {
            Ok(dbus::blocking::stdintf::org_freedesktop_dbus::RequestNameReply::PrimaryOwner) => Instance::First(conn),
            Ok(_) => match forward(&conn, &args.0) {
                Ok(()) => Instance::Forwarded,
                Err(err) => {
                    // The other Phanes is stuck or quitting: better a second window than none.
                    eprintln!("Phanes: cannot reach the running Phanes, opening a new window: {err}");
                    Instance::Alone
                }
            },
            Err(_) => Instance::Alone,
        }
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
        // To the front. GTK only on the main thread; a window still hidden
        // (Phanes starting) comes to the front when the frontend shows it.
        let app = app.clone();
        let _ = app.clone().run_on_main_thread(move || {
            let Some(window) = app.get_webview_window("main") else { return };
            if !window.is_visible().unwrap_or(false) {
                return;
            }
            if let Ok(gtk_window) = window.gtk_window() {
                use gtk::prelude::GtkWindowExt;
                if !token.is_empty() {
                    give_activation_token(&gtk_window, &token);
                }
                gtk_window.present();
            }
        });
    }

    /// Hand GTK the launcher's token, so `present` may bring the window to the
    /// front. On Wayland GTK 3 takes it only from the display, as GtkApplication
    /// gives it (a window's startup id does nothing there: GTK would ask for a
    /// token of its own, which GNOME refuses to an app the user isn't using,
    /// and shows "Phanes is ready" instead). On X11, from the window.
    fn give_activation_token(window: &gtk::ApplicationWindow, token: &str) {
        use gtk::glib::translate::{from_glib, ToGlibPtr};
        use gtk::prelude::{GtkWindowExt, ObjectExt, WidgetExt};
        let display = window.display();
        let wayland: gtk::glib::Type = unsafe { from_glib(gdk_wayland_sys::gdk_wayland_display_get_type()) };
        if display.type_().is_a(wayland) {
            let display: *mut gtk::gdk::ffi::GdkDisplay = display.to_glib_none().0;
            let token: gtk::glib::GString = token.into();
            unsafe {
                gdk_wayland_sys::gdk_wayland_display_set_startup_notification_id(display.cast(), token.to_glib_none().0);
            }
        } else {
            window.set_startup_id(token);
        }
    }
}

#[cfg(target_os = "linux")]
pub use bus::{claim, serve};
