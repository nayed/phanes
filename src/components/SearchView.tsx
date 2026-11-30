import { FileText, Search } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { vimMove } from "../app/vimKeys";
import type { SearchHit } from "../lib/fs";
import { basename, dirname } from "../lib/path";
import { showToast } from "../state/dialogs";
import { hideSearch, openSearchHit, setSearchQuery, useSearch } from "../state/search";
import { useWorkspace } from "../state/workspace";

interface Item {
  path: string;
  hit: SearchHit;
}

/** "1 result", "12 results". */
const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

/**
 * The sidebar's search view (Shift+Ctrl+F): a search field, then the matching
 * lines grouped by file. Typing searches (after a short pause); ↓ moves into
 * the results, ↑ / ↓ (j / k with Vim mode) move through them, Enter or a click
 * opens the file at the match; Escape goes back to the file tree.
 */
export function SearchView() {
  const query = useSearch((s) => s.query);
  const status = useSearch((s) => s.status);
  const results = useSearch((s) => s.results);
  const error = useSearch((s) => s.error);
  const focusRequest = useSearch((s) => s.focusRequest);
  const root = useWorkspace((s) => s.root);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);

  // Every hit in order, for the keyboard.
  const items = useMemo(
    (): Item[] => (results?.files ?? []).flatMap((f) => f.hits.map((hit) => ({ path: f.path, hit }))),
    [results],
  );
  const current = Math.min(active, items.length - 1);

  // Shift+Ctrl+F (again) focuses the field and selects what's in it.
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusRequest]);

  // Keep the active row in view.
  useLayoutEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>("[data-active]");
    if (!list || !row || document.activeElement !== list) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop - 34;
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
      setActive(0);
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
        setActive(Math.min(count - 1, current + 1));
        break;
      case "ArrowUp":
        if (current === 0) inputRef.current?.focus();
        else setActive(current - 1);
        break;
      case "Home":
        setActive(0);
        break;
      case "End":
        setActive(count - 1);
        break;
      case "PageDown":
        setActive(Math.min(count - 1, current + 10));
        break;
      case "PageUp":
        setActive(Math.max(0, current - 10));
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
    : !query
      ? "Type to search the text of every file"
      : status === "error"
        ? (error ?? "The search failed")
        : !results
          ? "Searching…"
          : results.total === 0
            ? "No results"
            : results.truncated
              ? `The first ${plural(results.total, "result")}, in ${plural(results.files.length, "file")}`
              : `${plural(results.total, "result")} in ${plural(results.files.length, "file")}`;

  let index = -1;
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
            setActive(0);
          }}
          onKeyDown={onInputKey}
        />
      </label>
      <p className="search-summary" role="status" data-busy={status === "searching" || undefined}>
        {summary}
      </p>
      <div
        ref={listRef}
        className="search-results"
        role="listbox"
        aria-label="Search results"
        tabIndex={items.length ? 0 : -1}
        aria-activedescendant={items.length ? `search-hit-${current}` : undefined}
        onKeyDown={onListKey}
      >
        {results?.files.map((file) => (
          <div key={file.path} className="search-file" role="group" aria-label={basename(file.path)}>
            <div
              className="search-file-header"
              title={file.path}
              onClick={() => open({ path: file.path, hit: file.hits[0] })}
            >
              <FileText size={15} className="tree-icon" aria-hidden />
              <span className="search-file-name">{basename(file.path)}</span>
              <span className="search-file-folder">{relativeFolder(file.path, root)}</span>
              <span className="search-file-count">{file.hits.length}</span>
            </div>
            {file.hits.map((hit) => {
              index++;
              const i = index;
              return (
                <div
                  key={`${hit.line}:${hit.column}`}
                  id={`search-hit-${i}`}
                  role="option"
                  aria-selected={i === current}
                  className="search-hit"
                  data-active={i === current || undefined}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setActive(i);
                    open({ path: file.path, hit });
                  }}
                >
                  <span className="search-hit-line">{hit.line}</span>
                  <Snippet hit={hit} />
                </div>
              );
            })}
          </div>
        ))}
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
