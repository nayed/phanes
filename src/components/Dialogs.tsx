import { X } from "lucide-react";
import { Fragment, useEffect, useRef, type ReactNode } from "react";
import { suspendShortcuts } from "../commands/keybindings";
import { listCommands } from "../commands/registry";
import { closePanel, useDialogs } from "../state/dialogs";
import { Palette } from "./Palette";
import { COLORSCHEMES } from "../app/theme";
import { useSettings } from "../state/settings";
import appIcon from "../../docs/icons/io.nayed.Phanes.svg";

/** Renders whichever dialog, panel or toast is currently requested. */
export function DialogHost() {
  const alert = useDialogs((s) => s.alert);
  const panel = useDialogs((s) => s.panel);
  const toast = useDialogs((s) => s.toast);
  const palette = useDialogs((s) => s.palette);
  const paletteQuery = useDialogs((s) => s.paletteQuery);
  return (
    <>
      {palette && <Palette key={palette} mode={palette} initialQuery={paletteQuery} />}
      {panel === "about" && <AboutDialog />}
      {panel === "shortcuts" && <ShortcutsDialog />}
      {alert && (
        <Modal label={alert.heading} onEscape={() => alert.resolve(alert.cancelId)} className="alert-dialog">
          <h2 className="dialog-heading">{alert.heading}</h2>
          {alert.body && <p className="dialog-body">{alert.body}</p>}
          <div className="dialog-buttons">
            {alert.buttons.map((b) => (
              <button
                key={b.id}
                type="button"
                className={`dialog-button ${b.appearance ?? "default"}`}
                data-autofocus={b.id === (alert.defaultId ?? alert.cancelId) || undefined}
                onClick={() => alert.resolve(b.id)}
              >
                {b.label}
              </button>
            ))}
          </div>
        </Modal>
      )}
      {toast && (
        <div key={toast.id} className="toast" role="status">
          {toast.message}
        </div>
      )}
    </>
  );
}

interface ModalProps {
  label: string;
  onEscape: () => void;
  className?: string;
  children: ReactNode;
}

/** A centered modal over a scrim. Traps focus and suspends app shortcuts while open. */
function Modal({ label, onEscape, className, children }: ModalProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const resume = suspendShortcuts();
    const previous = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const first = el?.querySelector<HTMLElement>("[data-autofocus]") ?? focusables(el)[0];
    (first ?? el)?.focus();
    return () => {
      resume();
      previous?.focus?.();
    };
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onEscape();
    } else if (e.key === "Tab") {
      const items = focusables(ref.current);
      if (!items.length) return;
      const i = items.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i + 1) % items.length;
      e.preventDefault();
      items[next].focus();
    }
  };

  return (
    <div className="modal-scrim" onPointerDown={(e) => e.target === e.currentTarget && onEscape()}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={`modal ${className ?? ""}`}
        onKeyDown={onKeyDown}
      >
        {children}
      </div>
    </div>
  );
}

function focusables(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return [...root.querySelectorAll<HTMLElement>("button, [href], input, [tabindex]:not([tabindex='-1'])")].filter(
    (el) => !el.hasAttribute("disabled"),
  );
}

function AboutDialog() {
  const scheme = useSettings((s) => s.scheme);
  return (
    <Modal label="About Phanes" onEscape={closePanel} className="about-dialog">
      <button type="button" className="icon-button small dialog-close" aria-label="Close" onClick={closePanel}>
        <X size={14} aria-hidden />
      </button>
      <img src={appIcon} alt="" width={96} height={96} />
      <h2 className="about-name">Phanes</h2>
      <p className="about-author">Nayed Saïd Ali</p>
      <p className="about-version">Version {__APP_VERSION__}</p>
      <p className="dialog-body">
        Write markdown on the left, read it on the right. A personal editor for GNOME.
      </p>
      <p className="about-meta">Color scheme: {COLORSCHEMES[scheme].name}</p>
    </Modal>
  );
}

/**
 * Keys handled by CodeMirror itself rather than the command registry. A space
 * separates keys pressed one after the other ("Esc Tab": Esc, then Tab).
 */
const EDITOR_KEYS: Array<[string, string]> = [
  ["Find and Replace", "Ctrl+F"],
  ["Go to Line", "Alt+Ctrl+G"],
  ["Undo", "Ctrl+Z"],
  ["Redo", "Shift+Ctrl+Z"],
  ["Indent", "Tab"],
  ["Unindent", "Shift+Tab"],
  // Tab indents inside the editor; after Esc, the next Tab moves focus instead.
  ["Leave the Editor", "Esc Tab"],
];

/** Keys Vim mode takes over while the editor has focus (docs/VIM.md). */
const VIM_KEYS: Array<[string, string]> = [
  ["Window commands, instead of Close Tab", "Ctrl+W"],
  ["Visual block, instead of Paste", "Ctrl+V"],
  ["Redo", "Ctrl+R"],
  ["Jump back, instead of Open Folder", "Ctrl+O"],
  ["Next match, instead of New File", "Ctrl+N"],
  ["Half page down / up", "Ctrl+D Ctrl+U"],
  ["Page down / up, instead of Find", "Ctrl+F Ctrl+B"],
  ["Increment / decrement, instead of Select All / Cut", "Ctrl+A Ctrl+X"],
];

/** Vim keys in the preview, the sidebar, search results and the outline, when they have focus (docs/VIM.md). */
const VIM_ELSEWHERE: Array<[string, string]> = [
  ["Preview: scroll, top / bottom, half page", "j k gg G Ctrl+D Ctrl+U"],
  ["Sidebar: move, top / bottom", "j k gg G"],
  ["Search results, outline: move, top / bottom", "j k gg G"],
  ["Sidebar: expand or open / collapse or go up", "l h"],
];

/** Phanes' ex commands. */
const VIM_EX: Array<[string, string]> = [
  ["List the commands (after letters: those starting so)", ":  Tab"],
  ["Save (to a path: Save As)", ":w [path]"],
  ["Save all", ":wa"],
  ["Close tab (! discards changes)", ":q[!]"],
  ["Save and close tab", ":wq  :x"],
  ["Close all tabs (! discards and quits)", ":qa[!]"],
  ["Open a file, Tab completes (alone: reload from disk)", ":e [path]"],
  ["New document, or open a file", ":tabnew [path]"],
  ["Next / previous tab", ":tabn  :tabp  gt  gT"],
  ["Show the workspace sidebar", ":Ex"],
  ["Wrapping, line numbers", ":set wrap  :set rnu  :set nu"],
  ["Share the system clipboard", ":set clipboard=unnamedplus"],
  ["Color scheme and mode, Tab completes", ":theme name [light|dark|system]"],
];

/** A shortcut (chords separated by spaces, pressed in turn), and any alternatives. */
function ShortcutKeys({ shortcut, alternatives = [] }: { shortcut: string; alternatives?: string[] }) {
  return (
    <dd>
      {[shortcut, ...alternatives].map((one, a) => (
        <Fragment key={a}>
          {a > 0 && <span className="shortcuts-then">or</span>}
          {one.split(" ").map((chord, i) => (
            <Fragment key={i}>
              {i > 0 && <span className="shortcuts-then">then</span>}
              {chord.split("+").map((k, j) => (
                <kbd key={j}>{k}</kbd>
              ))}
            </Fragment>
          ))}
        </Fragment>
      ))}
    </dd>
  );
}

/** Rows of Vim keys: alternatives separated by a slash. */
function VimKeyList({ rows }: { rows: Array<[string, string]> }) {
  return (
    <dl className="shortcuts-list">
      {rows.map(([label, keys]) => (
        <div key={label} className="shortcuts-row">
          <dt>{label}</dt>
          <dd>
            {keys.split(" ").map((chord, i) => (
              <Fragment key={i}>
                {i > 0 && <span className="shortcuts-then">/</span>}
                {chord.split("+").map((k, j) => (
                  <kbd key={j}>{k}</kbd>
                ))}
              </Fragment>
            ))}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ShortcutsDialog() {
  const commands = listCommands().filter((c) => c.shortcut);
  return (
    <Modal label="Keyboard Shortcuts" onEscape={closePanel} className="shortcuts-dialog">
      <div className="shortcuts-header">
        <h2 className="dialog-heading">Keyboard Shortcuts</h2>
        <button type="button" className="icon-button small" aria-label="Close" onClick={closePanel}>
          <X size={14} aria-hidden />
        </button>
      </div>
      <dl className="shortcuts-list">
        {[
          ...commands.map((c) => ({
            key: c.id,
            label: c.label,
            scope: c.scope === "tree" ? "in the file tree" : null,
            shortcut: c.shortcut!,
            alternatives: c.altShortcuts ?? [],
          })),
          ...EDITOR_KEYS.map(([label, shortcut]) => ({
            key: label,
            label,
            scope: "in the editor",
            shortcut,
            alternatives: [] as string[],
          })),
        ].map((row) => (
          <div key={row.key} className="shortcuts-row">
            <dt>
              {row.label}
              {row.scope && <span className="shortcuts-scope"> ({row.scope})</span>}
            </dt>
            <ShortcutKeys shortcut={row.shortcut} alternatives={row.alternatives} />
          </div>
        ))}
      </dl>

      <h3 className="shortcuts-section">Vim mode</h3>
      <p className="shortcuts-note">While the editor has focus, these keys go to Vim:</p>
      <VimKeyList rows={VIM_KEYS} />
      <p className="shortcuts-note">When the preview or the sidebar has focus:</p>
      <VimKeyList rows={VIM_ELSEWHERE} />
      <p className="shortcuts-note">Ex commands:</p>
      <dl className="shortcuts-list">
        {VIM_EX.map(([label, ex]) => (
          <div key={label} className="shortcuts-row">
            <dt>{label}</dt>
            <dd>
              <code className="shortcuts-ex">{ex}</code>
            </dd>
          </div>
        ))}
      </dl>
    </Modal>
  );
}
