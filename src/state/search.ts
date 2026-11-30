/**
 * Search in Files (docs/PHANES.md, "Search in files"): the sidebar's search
 * view, its query and results. Searching itself happens in Rust
 * (`search_workspace` in fs.rs); open files with unsaved changes are searched
 * as they are in the editor.
 *
 * While the view is open with a query, results follow the files: they refresh
 * after edits, saves and changes made outside Phanes.
 */
import { create } from "zustand";
import { getDocText, revealInEditor } from "../editor/documents";
import { onFilesChanged, searchWorkspace, type SearchHit, type SearchResults } from "../lib/fs";
import { isInside } from "../lib/path";
import { useEditorStatus } from "./editorStatus";
import { useSettings } from "./settings";
import { openFile, useTabs } from "./tabs";
import { useWorkspace } from "./workspace";

interface SearchStore {
  /** The sidebar shows the search view instead of the file tree. */
  open: boolean;
  query: string;
  status: "idle" | "searching" | "done" | "error";
  results: SearchResults | null;
  error: string | null;
  /** Bumped to ask the view to focus (and select) its search field. */
  focusRequest: number;
}

export const useSearch = create<SearchStore>(() => ({
  open: false,
  query: "",
  status: "idle",
  results: null,
  error: null,
  focusRequest: 0,
}));

/** Show the search view (and the sidebar if it was hidden), its field focused. */
export function showSearch(): void {
  if (!useSettings.getState().sidebarVisible) useSettings.getState().set({ sidebarVisible: true });
  useSearch.setState((s) => ({ open: true, focusRequest: s.focusRequest + 1 }));
  if (useSearch.getState().query) schedule(0);
}

/** Back to the file tree; the query stays for next time. */
export function hideSearch(): void {
  useSearch.setState({ open: false });
}

export function setSearchQuery(query: string): void {
  useSearch.setState({ query });
  schedule(250);
}

let timer: number | undefined;
let request = 0;

function schedule(delay: number): void {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => void run(), delay);
}

async function run(): Promise<void> {
  const { query, open } = useSearch.getState();
  const root = useWorkspace.getState().root;
  const id = ++request;
  if (!open) return;
  if (!root || !query) {
    useSearch.setState({ status: "idle", results: null, error: null });
    return;
  }
  // Open files with unsaved changes: their text in the editor, not on disk.
  const unsaved: Record<string, string> = {};
  for (const tab of useTabs.getState().tabs) {
    if (tab.dirty && tab.path && isInside(tab.path, root)) unsaved[tab.path] = getDocText(tab.id);
  }
  useSearch.setState({ status: "searching" });
  try {
    const results = await searchWorkspace(root, query, unsaved);
    if (id !== request || results.canceled) return; // a newer search is on its way
    useSearch.setState({ status: "done", results, error: null });
  } catch (err) {
    if (id !== request) return;
    useSearch.setState({ status: "error", results: null, error: err instanceof Error ? err.message : String(err) });
  }
}

/** Search again shortly, if the view is open with a query (files changed). */
function refreshSoon(): void {
  const { open, query } = useSearch.getState();
  if (open && query) schedule(400);
}

/** Open a result's file with the match selected. */
export async function openSearchHit(path: string, hit: SearchHit): Promise<void> {
  await openFile(path);
  revealInEditor(hit.line, hit.column, hit.length);
}

/** Keep results in step with the files. Once, at startup. */
export function installSearch(): void {
  // Edits in the editor (debounced there), switching tabs, saves.
  useEditorStatus.subscribe((s, prev) => {
    if (s.version !== prev.version) refreshSoon();
  });
  useTabs.subscribe((s, prev) => {
    if (s.tabs !== prev.tabs) refreshSoon();
  });
  // Changes made outside Phanes.
  void onFilesChanged(() => refreshSoon());
  // Another workspace: old results don't apply.
  useWorkspace.subscribe((s, prev) => {
    if (s.root === prev.root) return;
    useSearch.setState({ results: null, status: "idle" });
    refreshSoon();
  });
}
