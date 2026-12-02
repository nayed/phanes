import { Check, FileText, Search, Terminal } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { suspendShortcuts } from "../commands/keybindings";
import {
  isCommandEnabled,
  listCommands,
  runCommand,
  type CommandContext,
  type CommandId,
} from "../commands/registry";
import { listMarkdownFiles } from "../lib/fs";
import { fuzzyMatch, fuzzyMatchPath } from "../lib/fuzzy";
import { basename, tildify } from "../lib/path";
import { closePalette, openPalette, showToast, type PaletteMode } from "../state/dialogs";
import { useSettings } from "../state/settings";
import { activeTab, openFile, useTabs } from "../state/tabs";
import { RECENT_SHOWN, useWorkspace } from "../state/workspace";

/** Rows shown at most; typing narrows the rest down. */
const MAX_ROWS = 50;

/**
 * Commands the palette leaves out: its own two, and Open Recent Folder, which
 * needs a folder and is listed once per recent folder instead. (Commands that
 * need a tree item are left out by their scope or because they're disabled.)
 */
const HIDDEN = new Set<CommandId>(["app.commandPalette", "file.quickOpen", "workspace.openRecent"]);

interface Row {
  key: string;
  label: string;
  shortcut?: string;
  checked?: boolean;
  /** Matched characters of `label`, in bold. */
  indices: number[];
  run: () => void;
}

/** Labels that need their group to make sense out of the menu they come from. */
function commandLabel(id: CommandId, label: string): string {
  if (id.startsWith("scheme.")) return `Color Scheme: ${label}`;
  if (id === "theme.system" || id === "theme.light" || id === "theme.dark") return `Color Mode: ${label}`;
  return label;
}

/** Every command available right now, and the recent folders. */
function commandRows(): Row[] {
  const rows: Row[] = [];
  for (const c of listCommands()) {
    if (HIDDEN.has(c.id) || c.scope === "tree" || !isCommandEnabled(c.id)) continue;
    rows.push({
      key: c.id,
      label: commandLabel(c.id, c.label),
      shortcut: c.shortcut,
      checked: c.isChecked?.(),
      indices: [],
      run: () => void runCommand(c.id),
    });
  }
  const root = useWorkspace.getState().root;
  const recent = useSettings
    .getState()
    .recentWorkspaces.filter((p) => p !== root)
    .slice(0, RECENT_SHOWN);
  for (const path of recent) {
    const ctx: CommandContext = { path };
    rows.push({
      key: `recent:${path}`,
      label: `Open Recent Folder: ${tildify(path)}`,
      indices: [],
      run: () => void runCommand("workspace.openRecent", ctx),
    });
  }
  return rows;
}

/** A file as a row: its path relative to the workspace, the name standing out. */
function fileRow(path: string, root: string | null, indices: number[] = []): Row {
  const relative = root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : tildify(path);
  return {
    key: path,
    label: relative,
    indices,
    // The file may have gone since the list was read: say so, as commands do.
    run: () => void openFile(path).catch((err) => showToast(err instanceof Error ? err.message : String(err))),
  };
}

/** Case-insensitive, natural order, as the tree sorts names. */
const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/**
 * The command palette (Shift+Ctrl+P) and Go to File (Ctrl+P), one popover
 * at the top of the window: type to filter (fuzzy), ↑↓ to move, Enter or a
 * click to run, Escape or a click elsewhere to close. In Go to File, a `>`
 * typed first switches to commands, as in other editors.
 */
export function Palette({ mode, initialQuery = "" }: { mode: PaletteMode; initialQuery?: string }) {
  const [query, setQuery] = useState(initialQuery);
  const [active, setActive] = useState(0);
  const [files, setFiles] = useState<string[] | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** False when a click elsewhere closed the palette: focus stays where that click put it. */
  const restoreFocus = useRef(true);
  const root = useWorkspace((s) => s.root);

  // The commands as they are when the palette opens (enabled, checked).
  const commands = useMemo(() => (mode === "commands" ? commandRows() : []), [mode]);

  // The workspace's files, read once per opening.
  useEffect(() => {
    if (mode !== "files") return;
    if (!root) {
      setFiles([]);
      return;
    }
    let canceled = false;
    listMarkdownFiles(root)
      .then((list) => !canceled && setFiles(list))
      .catch(() => !canceled && setFiles([]));
    return () => {
      canceled = true;
    };
  }, [mode, root]);

  // Files to search: the open tabs' files (even outside the workspace) and the
  // workspace's, without the active one, sorted once per opening.
  const candidates = useMemo(() => {
    if (mode !== "files") return { open: [] as string[], all: [] as string[] };
    const tabs = useTabs.getState();
    const current = activeTab(tabs)?.path ?? null;
    const open = tabs.tabs.flatMap((t) => (t.path && t.path !== current ? [t.path] : []));
    const openSet = new Set(open);
    const rest = (files ?? []).filter((p) => p !== current && !openSet.has(p)).sort(collator.compare);
    return { open, all: [...open, ...rest] };
  }, [mode, files]);

  const rows = useMemo((): Row[] => {
    if (mode === "commands") {
      if (!query.trim()) return commands;
      return commands
        .flatMap((row) => {
          const m = fuzzyMatch(query, row.label);
          return m ? [{ row: { ...row, indices: m.indices }, score: m.score }] : [];
        })
        .sort((a, b) => b.score - a.score)
        .map((x) => x.row);
    }
    // Files: open tabs first when nothing is typed.
    if (!query.trim()) return candidates.all.slice(0, MAX_ROWS).map((p) => fileRow(p, root));
    return candidates.all
      .flatMap((path) => {
        const row = fileRow(path, root);
        const m = fuzzyMatchPath(query, row.label);
        return m ? [{ row: { ...row, indices: m.indices }, score: m.score }] : [];
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_ROWS)
      .map((x) => x.row);
  }, [mode, query, commands, candidates, root]);

  const highlighted = rows[Math.min(active, rows.length - 1)];

  // Global shortcuts pause while typing here; focus goes back where it was.
  useEffect(() => {
    const resume = suspendShortcuts();
    const previous = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    return () => {
      resume();
      if (restoreFocus.current) previous?.focus?.();
    };
  }, []);

  // Clicking elsewhere or leaving the window closes it.
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (panelRef.current?.contains(e.target as Node)) return;
      restoreFocus.current = false;
      closePalette();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("blur", closePalette);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("blur", closePalette);
    };
  }, []);

  // Keep the highlighted row in view (only the list scrolls).
  useLayoutEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>("[data-active]");
    if (!list || !row) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop - 6;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight + 6;
  }, [active, rows]);

  /** Close first, so focus is back in place, then run (it may move focus or open a dialog). */
  const choose = (row: Row) => {
    closePalette();
    setTimeout(row.run, 0);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Enter and the arrows belong to the input method while it composes text.
    if (e.nativeEvent.isComposing) return;
    const count = rows.length;
    switch (e.key) {
      case "ArrowDown":
        if (count) setActive((i) => (Math.min(i, count - 1) + 1) % count);
        break;
      case "ArrowUp":
        if (count) setActive((i) => (Math.min(i, count - 1) - 1 + count) % count);
        break;
      case "PageDown":
        if (count) setActive((i) => Math.min(count - 1, i + 10));
        break;
      case "PageUp":
        if (count) setActive((i) => Math.max(0, i - 10));
        break;
      case "Enter":
        if (highlighted) choose(highlighted);
        break;
      case "Escape":
        closePalette();
        break;
      case "Tab":
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const onChange = (value: string) => {
    if (mode === "files" && value.startsWith(">")) {
      openPalette("commands", value.slice(1)); // what came after `>` (pasted) carries over
      return;
    }
    setQuery(value);
    setActive(0);
  };

  const label = mode === "commands" ? "Run a command" : "Go to a file";
  const Icon = mode === "commands" ? Terminal : FileText;
  const empty =
    mode === "commands"
      ? "No commands match"
      : root && files === null
        ? "Looking for files…"
        : query.trim()
          ? "No files match"
          : root
            ? "No files"
            : "Open a folder to look for its files";

  return createPortal(
    <div ref={panelRef} className="palette" role="dialog" aria-label={label} onKeyDown={onKeyDown}>
      <label className="palette-search">
        <Search size={16} aria-hidden />
        <input
          ref={inputRef}
          type="text"
          placeholder={mode === "commands" ? "Search commands" : "Search files by name"}
          value={query}
          spellCheck={false}
          role="combobox"
          aria-label={label}
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={highlighted ? `palette-row-${rows.indexOf(highlighted)}` : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      </label>
      <div ref={listRef} id="palette-list" className="palette-list" role="listbox" aria-label={label}>
        {rows.map((row, i) => (
          <div
            key={row.key}
            id={`palette-row-${i}`}
            role="option"
            aria-selected={row === highlighted}
            className="palette-row"
            data-active={row === highlighted || undefined}
            onPointerDown={(e) => e.preventDefault()}
            onPointerMove={() => i !== active && setActive(i)}
            onClick={() => choose(row)}
          >
            <Icon size={15} className="palette-icon" aria-hidden />
            {mode === "files" ? (
              <FileLabel row={row} />
            ) : (
              <Highlighted text={row.label} indices={row.indices} className="palette-text" />
            )}
            {row.checked !== undefined && (
              <span className="palette-check" aria-label={row.checked ? "On" : "Off"}>
                {row.checked && <Check size={14} />}
              </span>
            )}
            {row.shortcut && <span className="palette-shortcut">{row.shortcut}</span>}
          </div>
        ))}
        {!rows.length && <div className="palette-empty">{empty}</div>}
      </div>
      <div className="palette-hints" aria-hidden>
        <span>
          <b>↑↓</b> move
        </span>
        <span>
          <b>Enter</b> {mode === "commands" ? "run" : "open"}
        </span>
        <span>
          <b>Esc</b> close
        </span>
        {mode === "files" && (
          <span>
            <b>&gt;</b> commands
          </span>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** The label with its matched characters in bold. */
function Highlighted({ text, indices, className }: { text: string; indices: number[]; className: string }) {
  const bold = new Set(indices);
  const parts: React.ReactNode[] = [];
  let run = "";
  let runBold = false;
  const flush = (key: number) => {
    if (run) parts.push(runBold ? <b key={key}>{run}</b> : run);
    run = "";
  };
  // Whole characters (an emoji is two UTF-16 units), at the UTF-16 positions the matcher gives.
  for (let i = 0; i < text.length; ) {
    const size = text.codePointAt(i)! > 0xffff ? 2 : 1;
    const b = bold.has(i);
    if (b !== runBold) {
      flush(i);
      runBold = b;
    }
    run += text.slice(i, i + size);
    i += size;
  }
  flush(text.length);
  return <span className={className}>{parts}</span>;
}

/** A file row: the name, then its folder in the muted color. */
function FileLabel({ row }: { row: Row }) {
  const slash = row.label.lastIndexOf("/");
  const name = basename(row.label);
  const folder = slash >= 0 ? row.label.slice(0, slash) : "";
  const offset = slash + 1;
  return (
    <span className="palette-label">
      <Highlighted
        text={name}
        className="palette-name"
        indices={row.indices.filter((i) => i >= offset).map((i) => i - offset)}
      />
      {folder && <Highlighted text={folder} className="palette-detail" indices={row.indices.filter((i) => i < slash)} />}
    </span>
  );
}
