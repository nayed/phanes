/**
 * Search in Files (docs/PHANES.md, "Search in files"): the sidebar's search
 * view, its query and results. Searching itself happens in Rust
 * (`search_workspace` in fs.rs); open files with unsaved changes are searched
 * as they are in the editor.
 *
 * While the view is open with a query, results follow the files: an edit, a
 * save or an outside change to a file searches that file again and updates
 * its results; a change Phanes can't pin on files (a folder) searches it all.
 */
import { create } from "zustand";
import { getDocText, revealInEditor } from "../editor/documents";
import { onFilesChanged, searchWorkspace, type SearchHit, type SearchResults } from "../lib/fs";
import { isInside, isMarkdown } from "../lib/path";
import { useEditorStatus } from "./editorStatus";
import { revealSidebar } from "./focus";
import { useGit } from "./git";
import { useSettings } from "./settings";
import { setSidebarView, sidebarView } from "./sidebar";
import { activeTab, openFile, useTabs, type Tab } from "./tabs";
import { useWorkspace } from "./workspace";

interface SearchStore {
  query: string;
  status: "idle" | "searching" | "done" | "error";
  results: SearchResults | null;
  /** The query `results` are for; different from `query` while a new one is searched. */
  searchedQuery: string;
  error: string | null;
  /** Bumped to ask the view to focus (and select) its search field. */
  focusRequest: number;
}

export const useSearch = create<SearchStore>(() => ({
  query: "",
  status: "idle",
  results: null,
  searchedQuery: "",
  error: null,
  focusRequest: 0,
}));

/** A query that searches something: spaces alone don't. */
const searchable = (query: string) => query.trim() !== "";

/** The sidebar shows the search view. */
const searchOpen = () => sidebarView() === "search";

/** Show the search view (and the sidebar if it was hidden), its field focused. */
export function showSearch(): void {
  revealSidebar();
  setSidebarView("search");
  useSearch.setState((s) => ({ focusRequest: s.focusRequest + 1 }));
  if (searchable(useSearch.getState().query)) scheduleFull(0);
}

/** Back to the file tree; the query stays for next time. */
export function hideSearch(): void {
  if (searchOpen()) setSidebarView("files");
}

export function setSearchQuery(query: string): void {
  useSearch.setState({ query });
  scheduleFull(250);
}

/* ---------- Running searches ---------- */

let fullTimer: number | undefined;
let filesTimer: number | undefined;
/** Bumped by every full search, and when the workspace changes: older answers are dropped. */
let generation = 0;
/** Full searches still running; a file refresh waits for them (they'd overwrite it). */
let fullRunning = 0;
/** A full search is scheduled and hasn't started yet. */
let fullPending = false;
/** A one-file refresh is running; the next waits, so they land in order. */
let filesRunning = false;
/** Files to search again, collected until things settle. */
const pendingFiles = new Set<string>();

function scheduleFull(delay: number): void {
  window.clearTimeout(fullTimer);
  window.clearTimeout(filesTimer);
  pendingFiles.clear(); // a full search covers them
  fullPending = true;
  fullTimer = window.setTimeout(() => {
    fullPending = false;
    void runFull();
  }, delay);
}

/** Open files with unsaved changes in the workspace, and their text in the editor. */
function unsavedTexts(root: string): Record<string, string> {
  const unsaved: Record<string, string> = {};
  for (const tab of useTabs.getState().tabs) {
    if (tab.dirty && tab.path && isInside(tab.path, root)) unsaved[tab.path] = getDocText(tab.id);
  }
  return unsaved;
}

async function runFull(): Promise<void> {
  const { query } = useSearch.getState();
  const root = useWorkspace.getState().root;
  const id = ++generation;
  if (!searchOpen()) return;
  if (!root || !searchable(query)) {
    useSearch.setState({ status: "idle", results: null, searchedQuery: "", error: null });
    return;
  }
  useSearch.setState({ status: "searching" });
  fullRunning++;
  try {
    const results = await searchWorkspace(root, query, unsavedTexts(root));
    if (id !== generation || results.canceled) return; // a newer search is on its way
    useSearch.setState({ status: "done", results, searchedQuery: query, error: null });
  } catch (err) {
    if (id !== generation) return;
    useSearch.setState({
      status: "error",
      results: null,
      searchedQuery: "",
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    fullRunning--;
  }
}

/** Search these files again soon; a full search if there are no results to update. */
function refreshFiles(paths: string[]): void {
  const { query, results, searchedQuery } = useSearch.getState();
  if (!searchOpen() || !searchable(query)) return;
  if (!results || searchedQuery !== query) {
    // A full search on its way: don't restart it (frequent changes would keep
    // the first results from ever coming); refresh these files after it.
    if (!fullPending && fullRunning === 0) {
      scheduleFull(400);
      return;
    }
  }
  for (const path of paths) pendingFiles.add(path);
  window.clearTimeout(filesTimer);
  filesTimer = window.setTimeout(() => void runFiles(), 400);
}

async function runFiles(): Promise<void> {
  if (fullRunning > 0 || fullPending || filesRunning) {
    filesTimer = window.setTimeout(() => void runFiles(), 200);
    return;
  }
  const root = useWorkspace.getState().root;
  const { query } = useSearch.getState();
  const paths = [...pendingFiles];
  pendingFiles.clear();
  if (!root || !paths.length) return;
  const id = generation;
  filesRunning = true;
  try {
    const fresh = await searchWorkspace(root, query, unsavedTexts(root), paths);
    const s = useSearch.getState();
    if (id !== generation || !s.results || s.searchedQuery !== query) return;
    useSearch.setState({ results: merge(s.results, fresh, paths) });
  } catch {
    // The full results stay; the next change or search will catch up.
  } finally {
    filesRunning = false;
  }
}

/**
 * Compare by code point, as Rust orders strings (UTF-8 bytes), not by UTF-16
 * unit as `<` does: an emoji (above U+FFFF) and a full-width character would
 * otherwise swap places after a refresh.
 */
function byCodePoint(x: string, y: string): number {
  for (let i = 0, j = 0; i < x.length && j < y.length; ) {
    const a = x.codePointAt(i)!;
    const b = y.codePointAt(j)!;
    if (a !== b) return a - b;
    i += a > 0xffff ? 2 : 1;
    j += b > 0xffff ? 2 : 1;
  }
  return x.length - y.length;
}

/** Results with those of `paths` replaced by `fresh`, in the same order as Rust's. */
function merge(results: SearchResults, fresh: SearchResults, paths: string[]): SearchResults {
  // By real path: the full search may have listed a file through a linked
  // folder, and the refresh under the path its tab uses. Either way, one file.
  const replaced = new Set([...fresh.covered, ...fresh.files.map((f) => f.real)]);
  const asked = new Set(paths);
  const kept = results.files.filter((f) => !replaced.has(f.real) && !asked.has(f.path));
  const files = [...kept, ...fresh.files].sort((a, b) => byCodePoint(a.path.toLowerCase(), b.path.toLowerCase()));
  const total = files.reduce((n, f) => n + f.hits.length, 0);
  return { files, total, truncated: results.truncated, canceled: false, covered: [] };
}

/* ---------- Opening a result ---------- */

/** Open a result's file with the match selected (in Preview mode, Split first, so it shows). */
export async function openSearchHit(path: string, hit: SearchHit): Promise<void> {
  await openFile(path);
  const settings = useSettings.getState();
  if (settings.viewMode === "preview") {
    settings.set({ viewMode: "split" });
    // Let the editor appear before putting the cursor in it.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  revealInEditor(hit.line, hit.column, hit.length);
}

/* ---------- Following the files ---------- */

/** Paths of tabs whose text for the search changed: unsaved state, closed, renamed. */
function changedTabs(prev: Tab[], next: Tab[]): string[] {
  const before = new Map(prev.flatMap((t) => (t.path ? [[t.id, t] as const] : [])));
  const paths = new Set<string>();
  for (const tab of next) {
    const old = before.get(tab.id);
    before.delete(tab.id);
    if (!tab.path) continue;
    if (!old || old.path !== tab.path || old.dirty !== tab.dirty) {
      paths.add(tab.path);
      if (old?.path && old.path !== tab.path) paths.add(old.path);
    }
  }
  for (const closed of before.values()) if (closed.path) paths.add(closed.path); // back to its text on disk
  return [...paths];
}

/** Keep results in step with the files. Once, at startup. */
export function installSearch(): void {
  // Edits in the editor (debounced there): the active file only.
  useEditorStatus.subscribe((s, prev) => {
    if (s.version === prev.version) return;
    const path = activeTab()?.path;
    if (path && useTabs.getState().tabs.find((t) => t.path === path)?.dirty) refreshFiles([path]);
  });
  // Leaving a tab: its last edits may not have reached the debounce above.
  useTabs.subscribe((s, prev) => {
    if (s.activeId === prev.activeId) return;
    const left = prev.tabs.find((t) => t.id === prev.activeId);
    if (left?.path && left.dirty) refreshFiles([left.path]);
  });
  // Saves, discarded changes, closed or renamed tabs.
  useTabs.subscribe((s, prev) => {
    if (s.tabs === prev.tabs) return;
    const paths = changedTabs(prev.tabs, s.tabs);
    if (paths.length) refreshFiles(paths);
  });
  // Changes made outside Phanes: files again, or everything for a folder.
  void onFilesChanged((all) => {
    // Git's own writes in .git (watched for the tree's git status) change no text.
    const gitDirs = useGit.getState().gitDirs;
    const paths = all.filter((p) => !gitDirs.some((dir) => isInside(p, dir)));
    if (!paths.length) return;
    if (paths.every(isMarkdown)) refreshFiles(paths);
    else {
      const { query } = useSearch.getState();
      if (searchOpen() && searchable(query)) scheduleFull(400);
    }
  });
  // Another workspace: old results (and searches still running) don't apply.
  useWorkspace.subscribe((s, prev) => {
    if (s.root === prev.root) return;
    generation++;
    useSearch.setState({ results: null, searchedQuery: "", status: "idle" });
    if (searchOpen() && searchable(useSearch.getState().query)) scheduleFull(400);
  });
}
