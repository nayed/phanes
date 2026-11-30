import { FileText, Search } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { vimMove } from "../app/vimKeys";
import type { SearchHit } from "../lib/fs";
import { basename, dirname } from "../lib/path";
import { showToast } from "../state/dialogs";
import { hideSearch, openSearchHit, setSearchQuery, useSearch } from "../state/search";
import { useWorkspace } from "../state/workspace";

/** A row of the results: a file's header (opens its first match) or one matching line. */
interface Item {
  kind: "file" | "hit";
  path: string;
  hit: SearchHit;
  /** Stable across refreshes, to keep the highlight on the same result. */
  key: string;
  /** A header's number of matching lines. */
  count?: number;
}

/** "1 result", "12 results". */
const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

/**
 * The focus request this view last acted on, kept across mounts: the view
 * mounts again when the sidebar or the workspace comes back, which must not
 * take focus from the editor. Only a new request (Shift+Ctrl+F, the button) does.
 */
let handledFocusRequest = 0;

/**
 * The sidebar's search view (Shift+Ctrl+F): a search field, then the matching
 * lines grouped by file. Typing searches (after a short pause); ↓ moves into
 * the results, ↑ / ↓ (j / k with Vim mode) move through them, Enter or a click
 * opens the file at the match; Escape goes back to the file tree.
 */
export function SearchView() {
  const query = useSearch((s) => s.query);
  const results = useSearch((s) => s.results);
  const searchedQuery = useSearch((s) => s.searchedQuery);
  const status = useSearch((s) => s.status);
  const error = useSearch((s) => s.error);
  const focusRequest = useSearch((s) => s.focusRequest);
  const root = useWorkspace((s) => s.root);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const lastActive = useRef<{ index: number; path: string; line: number } | null>(null);

  // Results for an older query are hidden while the new one is searched.
  const shown = results && searchedQuery === query ? results : null;

  // Every row in order, headers included, for the keyboard.
  const items = useMemo(
    (): Item[] =>
      (shown?.files ?? []).flatMap((f) => [
        { kind: "file" as const, path: f.path, hit: f.hits[0], key: `file:${f.path}`, count: f.hits.length },
        ...f.hits.map((hit) => ({ kind: "hit" as const, path: f.path, hit, key: `hit:${f.path}:${hit.line}:${hit.column}` })),
      ]),
    [shown],
  );

  // The highlighted row: the same result after a refresh, or the nearest line
  // of the same file if its line moved, or the same place in the list.
  const current = useMemo(() => {
    if (!items.length) return -1;
    const exact = items.findIndex((i) => i.key === activeKey);
    if (exact >= 0) return exact;
    const last = lastActive.current;
    if (last) {
      let best = -1;
      items.forEach((item, i) => {
        if (item.kind !== "hit" || item.path !== last.path) return;
        if (best < 0 || Math.abs(item.hit.line - last.line) < Math.abs(items[best].hit.line - last.line)) best = i;
      });
      if (best >= 0) return best;
      return Math.min(last.index, items.length - 1);
    }
    return items[0].kind === "file" && items.length > 1 ? 1 : 0;
  }, [items, activeKey]);
  useEffect(() => {
    if (current >= 0) lastActive.current = { index: current, path: items[current].path, line: items[current].hit.line };
  }, [current, items]);
  const select = (i: number) => setActiveKey(items[i]?.key ?? null);

  // Shift+Ctrl+F (again) focuses the field and selects what's in it.
  useEffect(() => {
    if (focusRequest === handledFocusRequest) return;
    handledFocusRequest = focusRequest;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusRequest]);

  // Keep the active row in view while the results have focus.
  useLayoutEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>("[data-active]");
    if (!list || !row || document.activeElement !== list) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop - 6;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight + 6;
  }, [current, items]);

  const open = (item: Item) => {
    void openSearchHit(item.path, item.hit).catch((err) =>
      showToast(err instanceof Error ? err.message : String(err)),
    );
  };

  /** Back to the file tree, focus on its current row. */
  const close = () => {
    hideSearch();
    setTimeout(() => document.querySelector<HTMLElement>("[data-tree] [tabindex='0']")?.focus(), 0);
  };

  const onInputKey = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") close();
    else if (e.key === "ArrowDown" && items.length) {
      select(current);
      listRef.current?.focus();
    } else if (e.key === "Enter" && items.length) open(items[current]);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const onListKey = (e: React.KeyboardEvent) => {
    const count = items.length;
    if (!count) return;
    const move = vimMove(e.nativeEvent);
    const key =
      move === "down" ? "ArrowDown" : move === "up" ? "ArrowUp" : move === "top" ? "Home" : move === "bottom" ? "End" : e.key;
    switch (key) {
      case "ArrowDown":
        select(Math.min(count - 1, current + 1));
        break;
      case "ArrowUp":
        if (current === 0) inputRef.current?.focus();
        else select(current - 1);
        break;
      case "Home":
        select(0);
        break;
      case "End":
        select(count - 1);
        break;
      case "PageDown":
        select(Math.min(count - 1, current + 10));
        break;
      case "PageUp":
        select(Math.max(0, current - 10));
        break;
      case "Enter":
        open(items[current]);
        break;
      case "Escape":
        inputRef.current?.focus();
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const summary = !root
    ? "Open a folder to search its files"
    : !query.trim()
      ? "Type to search the text of every file"
      : status === "error"
        ? (error ?? "The search failed")
        : !shown
          ? "Searching…"
          : shown.total === 0
            ? "No results"
            : shown.truncated
              ? `The first ${plural(shown.total, "result")}, in ${plural(shown.files.length, "file")}`
              : `${plural(shown.total, "result")} in ${plural(shown.files.length, "file")}`;

  return (
    <div className="search-view">
      <label className="search-field">
        <Search size={15} aria-hidden />
        <input
          ref={inputRef}
          type="text"
          placeholder="Search in files"
          aria-label="Search in files"
          title="Case-insensitive, unless the search has a capital letter"
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setSearchQuery(e.target.value);
            setActiveKey(null);
            lastActive.current = null;
          }}
          onKeyDown={onInputKey}
        />
      </label>
      <p className="search-summary" role="status">
        {summary}
      </p>
      <div
        ref={listRef}
        className="search-results"
        role="listbox"
        aria-label="Search results"
        aria-busy={status === "searching"}
        tabIndex={items.length ? 0 : -1}
        aria-activedescendant={current >= 0 ? `search-row-${current}` : undefined}
        onKeyDown={onListKey}
      >
        {items.map((item, i) =>
          item.kind === "file" ? (
            <div
              key={item.key}
              id={`search-row-${i}`}
              role="option"
              aria-selected={i === current}
              className="search-file-header"
              data-active={i === current || undefined}
              title={item.path}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => {
                select(i);
                open(item);
              }}
            >
              <FileText size={15} className="tree-icon" aria-hidden />
              <span className="search-file-name">{basename(item.path)}</span>
              <span className="search-file-folder">{relativeFolder(item.path, root)}</span>
              <span className="search-file-count">{item.count}</span>
            </div>
          ) : (
            <div
              key={item.key}
              id={`search-row-${i}`}
              role="option"
              aria-selected={i === current}
              className="search-hit"
              data-active={i === current || undefined}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => {
                select(i);
                open(item);
              }}
            >
              <span className="search-hit-line">{item.hit.line}</span>
              <Snippet hit={item.hit} />
            </div>
          ),
        )}
      </div>
    </div>
  );
}

/** The folder of a file, relative to the workspace ("" at its root). */
function relativeFolder(path: string, root: string | null): string {
  const folder = dirname(path);
  if (!root || folder === root) return "";
  return folder.startsWith(`${root}/`) ? folder.slice(root.length + 1) : folder;
}

/** The snippet with each match marked. */
function Snippet({ hit }: { hit: SearchHit }) {
  const parts: React.ReactNode[] = [];
  let at = 0;
  hit.ranges.forEach(([from, to], i) => {
    if (from > at) parts.push(hit.snippet.slice(at, from));
    parts.push(<mark key={i}>{hit.snippet.slice(from, to)}</mark>);
    at = to;
  });
  if (at < hit.snippet.length) parts.push(hit.snippet.slice(at));
  return <span className="search-hit-text">{parts}</span>;
}
