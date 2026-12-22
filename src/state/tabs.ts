import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { create } from "zustand";
import {
  createDoc,
  deleteDoc,
  getDocSavedText,
  getDocText,
  isDocDirty,
  replaceDocText,
  setDocSaved,
  setDocUpdateHandler,
  showDoc,
} from "../editor/documents";
import { allowAssetDir, pathInfo, readTextFile, writeTextFile } from "../lib/fs";
import { basename, dirname, extname, isInside, join, rebase } from "../lib/path";
import { ask } from "./dialogs";
import { useEditorStatus } from "./editorStatus";
import { emptyMemory, useSettings } from "./settings";
import { refreshTree, useWorkspace } from "./workspace";

export interface Tab {
  id: string;
  /** Absolute path, or null for an untitled document. */
  path: string | null;
  /** File name, or "Untitled", "Untitled 2"… */
  title: string;
  dirty: boolean;
  /** The file's line ending, kept when saving. */
  lineEnding: "\n" | "\r\n";
  /**
   * Set when another program changed the file while this tab has unsaved
   * changes ("changed"), or the file is no longer there ("deleted"). A banner
   * says so (DiskBanner); saving or reloading clears it.
   */
  disk?: "changed" | "deleted";
}

interface TabsStore {
  tabs: Tab[];
  activeId: string | null;
}

export const useTabs = create<TabsStore>(() => ({ tabs: [], activeId: null }));

export const activeTab = (s: TabsStore = useTabs.getState()): Tab | null =>
  s.tabs.find((t) => t.id === s.activeId) ?? null;

let nextId = 1;
const newId = () => `tab-${nextId++}`;

function patchTab(id: string, patch: Partial<Tab>): void {
  useTabs.setState((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
}

/* ---------- Editor updates ---------- */

setDocUpdateHandler((id, update) => {
  if (update.docChanged) {
    const tab = useTabs.getState().tabs.find((t) => t.id === id);
    // A file that's gone has nothing saved to match, whatever the text.
    const dirty = isDocDirty(id) || tab?.disk === "deleted";
    if (tab && tab.dirty !== dirty) patchTab(id, { dirty });
    // Edited back to what's on disk: nothing left to choose between.
    if (tab?.disk === "changed" && !dirty) patchTab(id, { disk: undefined });
  }
  if (id === useTabs.getState().activeId) useEditorStatus.getState().fromUpdate(update);
});

/* ---------- Opening and activating ---------- */

export function activateTab(id: string | null): void {
  useTabs.setState({ activeId: id });
  showDoc(id);
  useEditorStatus.getState().reset(id);
  rememberSession();
}

function untitledTitle(): string {
  const used = new Set(useTabs.getState().tabs.map((t) => t.title));
  if (!used.has("Untitled")) return "Untitled";
  let n = 2;
  while (used.has(`Untitled ${n}`)) n++;
  return `Untitled ${n}`;
}

/** Insert a tab after the active one and activate it. */
function addTab(tab: Tab, text: string, activate = true): void {
  createDoc(tab.id, text);
  useTabs.setState((s) => {
    const i = s.tabs.findIndex((t) => t.id === s.activeId);
    const tabs = [...s.tabs];
    tabs.splice(i < 0 ? tabs.length : i + 1, 0, tab);
    return { tabs };
  });
  if (activate) activateTab(tab.id);
}

/**
 * A new untitled document. `path` gives it a target file (e.g. `phanes new.md`);
 * a tab that already targets that file is focused instead (`phanes new.md`
 * again, or `:e new.md`): two would overwrite each other when saved.
 */
export function newUntitledTab(path: string | null = null): void {
  const existing = path ? useTabs.getState().tabs.find((t) => t.path === path) : undefined;
  if (existing) {
    activateTab(existing.id);
    return;
  }
  addTab(
    { id: newId(), path, title: path ? basename(path) : untitledTitle(), dirty: false, lineEnding: "\n" },
    "",
  );
}

/** An untitled tab nobody typed in, which opening a file can replace. */
function isPristineUntitled(tab: Tab | null): boolean {
  return !!tab && tab.path === null && !tab.dirty && getDocText(tab.id) === "";
}

/** Open a file in a tab, or focus its tab if it is already open. */
export async function openFile(path: string, opts: { activate?: boolean } = {}): Promise<void> {
  const activate = opts.activate ?? true;
  const alreadyOpen = () => {
    const existing = useTabs.getState().tabs.find((t) => t.path === path);
    if (existing && activate) activateTab(existing.id);
    return !!existing;
  };
  if (alreadyOpen()) return;
  const text = await readTextFile(path);
  const root = useWorkspace.getState().root;
  if (!root || !isInside(path, root)) await allowAssetDir(dirname(path));
  // Opened again meanwhile (a double-click): two tabs would overwrite each other when saved.
  if (alreadyOpen()) return;
  const replace = activate ? activeTab() : null;
  addTab(
    {
      id: newId(),
      path,
      title: basename(path),
      dirty: false,
      lineEnding: text.includes("\r\n") ? "\r\n" : "\n",
    },
    text,
    activate,
  );
  if (replace && isPristineUntitled(replace)) removeTab(replace.id);
  rememberSession();
}

/* ---------- Saving ---------- */

/** Save a tab; untitled tabs ask for a name. Returns false if canceled or failed. */
export async function saveTab(id: string | null = useTabs.getState().activeId): Promise<boolean> {
  const tab = useTabs.getState().tabs.find((t) => t.id === id);
  if (!tab) return false;
  if (!tab.path) return saveTabAs(tab.id);
  await write(tab, tab.path);
  return true;
}

/** Save a tab under a new name chosen in the GTK save dialog. */
export async function saveTabAs(id: string | null = useTabs.getState().activeId): Promise<boolean> {
  const tab = useTabs.getState().tabs.find((t) => t.id === id);
  if (!tab) return false;
  const root = useWorkspace.getState().root;
  const folder = tab.path ? dirname(tab.path) : (root ?? undefined);
  const name = tab.path ? basename(tab.path) : `${tab.title}.md`;
  const picked = await saveDialog({
    title: "Save As",
    defaultPath: folder ? join(folder, name) : name,
    filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
  });
  if (!picked) return false;
  await saveTabTo(tab.id, picked);
  return true;
}

/** Save a tab to `path` (".md" added when it has no extension), which becomes its file. */
export async function saveTabTo(id: string, target: string): Promise<void> {
  const tab = useTabs.getState().tabs.find((t) => t.id === id);
  if (!tab) return;
  const root = useWorkspace.getState().root;
  const path = extname(target) ? target : `${target}.md`;
  // Another tab showing the file being overwritten no longer matches it.
  const other = useTabs.getState().tabs.find((t) => t.path === path && t.id !== tab.id);
  if (other) removeTab(other.id);
  await write(tab, path);
  patchTab(tab.id, { path, title: basename(path) });
  if (!root || !isInside(path, root)) await allowAssetDir(dirname(path));
  rememberSession();
}

/** Save every tab with unsaved changes. False if one was canceled or failed. */
export async function saveAllTabs(): Promise<boolean> {
  for (const tab of useTabs.getState().tabs) {
    if (tab.dirty && !(await saveTab(tab.id))) return false;
  }
  return true;
}

/** Load a tab's file again from disk, asking first if it has unsaved changes. */
export async function reloadTab(id: string | null = useTabs.getState().activeId): Promise<boolean> {
  const tab = useTabs.getState().tabs.find((t) => t.id === id);
  if (!tab?.path) return false;
  if (tab.dirty) {
    const choice = await ask({
      heading: "Reload From Disk?",
      body: `“${tab.title}” has unsaved changes. Reloading it discards them.`,
      buttons: [
        { id: "cancel", label: "Cancel" },
        { id: "reload", label: "Reload", appearance: "destructive" },
      ],
      cancelId: "cancel",
      defaultId: "cancel",
    });
    if (choice !== "reload") return false;
  }
  await discardAndReload(tab.id);
  return true;
}

/**
 * Load a tab's file again from disk, replacing its text without asking (the
 * banner's Discard and Reload). Undo brings the previous text back.
 */
export async function discardAndReload(id: string | null = useTabs.getState().activeId): Promise<void> {
  const tab = useTabs.getState().tabs.find((t) => t.id === id);
  if (!tab?.path) return;
  const text = await readTextFile(tab.path);
  replaceDocText(tab.id, text);
  patchTab(tab.id, { dirty: false, disk: undefined, lineEnding: lineEndingOf(text) });
}

const lineEndingOf = (text: string): Tab["lineEnding"] => (text.includes("\r\n") ? "\r\n" : "\n");

/** How CodeMirror holds a file's text: `\n` line endings. */
const normalized = (text: string) => text.replace(/\r\n?/g, "\n");

/**
 * The file of a tab changed on disk, or may have (diskChanges.ts calls this
 * for every change the watcher reports, Phanes' own saves included):
 *
 * - Same text as the tab shows, or as last loaded or saved: nothing to do.
 * - No unsaved changes: reload it, keeping the cursor (live reload).
 * - Unsaved changes: keep them and show the banner, which offers to discard
 *   them and reload; saving overwrites the file instead.
 * - The file is gone (deleted, or moved away): the tab counts as unsaved,
 *   with a banner, so closing it asks and saving puts the file back.
 */
export async function followDiskChange(id: string): Promise<void> {
  const tab = useTabs.getState().tabs.find((t) => t.id === id);
  const path = tab?.path;
  if (!path) return;
  let text: string | null = null;
  try {
    const info = await pathInfo(path);
    if (info.exists && !info.isDir) text = await readTextFile(path);
  } catch {
    return; // unreadable for now (e.g. half written): the next change will tell
  }
  const now = useTabs.getState().tabs.find((t) => t.id === id);
  if (!now || now.path !== path) return; // closed or renamed meanwhile
  if (text === null) {
    if (now.disk !== "deleted") patchTab(id, { disk: "deleted", dirty: true });
    return;
  }
  const disk = normalized(text);
  if (disk === getDocText(id)) {
    setDocSaved(id, disk);
    patchTab(id, { disk: undefined, dirty: false, lineEnding: lineEndingOf(text) });
  } else if (disk === getDocSavedText(id)) {
    // Phanes' own save, or the file came back as it was.
    if (now.disk === "deleted") patchTab(id, { disk: undefined, dirty: isDocDirty(id) });
  } else if (!isDocDirty(id)) {
    replaceDocText(id, disk);
    patchTab(id, { disk: undefined, dirty: false, lineEnding: lineEndingOf(text) });
  } else {
    // What's on disk is now the saved version: the tab stays unsaved against it.
    setDocSaved(id, disk);
    patchTab(id, { disk: "changed", dirty: true });
  }
}

async function write(tab: Tab, path: string): Promise<void> {
  const text = getDocText(tab.id);
  const isNew = !(await pathInfo(path)).exists;
  await writeTextFile(path, tab.lineEnding === "\r\n" ? text.replace(/\n/g, "\r\n") : text);
  // What was written, not what the document is now: typing goes on meanwhile.
  setDocSaved(tab.id, text);
  patchTab(tab.id, { dirty: isDocDirty(tab.id), disk: undefined });
  const root = useWorkspace.getState().root;
  if (isNew && root && isInside(path, root)) await refreshTree();
}

/* ---------- Closing ---------- */

function removeTab(id: string): void {
  const { tabs, activeId } = useTabs.getState();
  const i = tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  const rest = tabs.filter((t) => t.id !== id);
  useTabs.setState({ tabs: rest });
  deleteDoc(id);
  if (activeId === id) {
    const next = rest[Math.min(i, rest.length - 1)] ?? null;
    activateTab(next?.id ?? null);
  } else {
    rememberSession();
  }
}

/**
 * Ask what to do with unsaved changes. Returns false when the user cancels
 * (or cancels the save dialog).
 */
async function settleUnsaved(tab: Tab): Promise<boolean> {
  if (!tab.dirty) return true;
  activateTab(tab.id);
  const choice = await ask({
    heading: "Save Changes?",
    body: `“${tab.title}” has unsaved changes. Changes which are not saved will be permanently lost.`,
    buttons: [
      { id: "cancel", label: "Cancel" },
      { id: "discard", label: "Discard", appearance: "destructive" },
      { id: "save", label: "Save", appearance: "suggested" },
    ],
    cancelId: "cancel",
    defaultId: "save",
  });
  if (choice === "cancel") return false;
  if (choice === "save") {
    // Again if something was typed during the save: the tab closes next.
    do {
      if (!(await saveTab(tab.id))) return false;
    } while (isDocDirty(tab.id));
  }
  return true;
}

export async function closeTab(id: string | null = useTabs.getState().activeId): Promise<boolean> {
  const tab = useTabs.getState().tabs.find((t) => t.id === id);
  if (!tab) return false;
  if (!(await settleUnsaved(tab))) return false;
  removeTab(tab.id);
  return true;
}

/** Close a tab without asking, discarding unsaved changes (Vim's `:q!`). */
export function discardTab(id: string | null = useTabs.getState().activeId): void {
  if (id) removeTab(id);
}

/** Close every tab without asking, discarding unsaved changes (Vim's `:qa!`). */
export function discardAllTabs(): void {
  for (const tab of useTabs.getState().tabs) deleteDoc(tab.id);
  useTabs.setState({ tabs: [] });
  activateTab(null);
}

/** Close every tab, asking about unsaved ones. False if the user canceled. */
export async function closeAllTabs(): Promise<boolean> {
  for (const tab of [...useTabs.getState().tabs]) {
    const current = useTabs.getState().tabs.find((t) => t.id === tab.id);
    if (current && !(await settleUnsaved(current))) return false;
  }
  for (const tab of useTabs.getState().tabs) deleteDoc(tab.id);
  useTabs.setState({ tabs: [] });
  activateTab(null);
  return true;
}

/** Ask about unsaved changes in every tab (for quitting). False if canceled. */
export async function settleAllUnsaved(): Promise<boolean> {
  for (const tab of useTabs.getState().tabs) {
    if (tab.dirty && !(await settleUnsaved(tab))) return false;
  }
  return true;
}

export function cycleTab(step: 1 | -1): void {
  const { tabs, activeId } = useTabs.getState();
  if (tabs.length < 2) return;
  const i = tabs.findIndex((t) => t.id === activeId);
  activateTab(tabs[(i + step + tabs.length) % tabs.length].id);
}

/* ---------- Following file changes made from the tree ---------- */

/** A file or folder was renamed: retarget the tabs inside it. */
export function onPathRenamed(from: string, to: string): void {
  useTabs.setState((s) => ({
    tabs: s.tabs.map((t) =>
      t.path && isInside(t.path, from)
        ? { ...t, path: rebase(t.path, from, to), title: basename(rebase(t.path, from, to)) }
        : t,
    ),
  }));
  rememberSession();
}

/** Tabs showing files inside `path` (a file or folder). */
export function tabsInside(path: string): Tab[] {
  return useTabs.getState().tabs.filter((t) => t.path && isInside(t.path, path));
}

/** Close tabs for files inside `path` without asking (they were trashed). */
export function dropTabsInside(path: string): void {
  for (const tab of tabsInside(path)) removeTab(tab.id);
}

/* ---------- Session ---------- */

/** Remember the open files of the workspace, to reopen them next launch. */
function rememberSession(): void {
  const root = useWorkspace.getState().root;
  if (!root) return;
  const s = useTabs.getState();
  const active = activeTab(s);
  useSettings.getState().rememberWorkspace(root, {
    tabs: s.tabs.flatMap((t) => (t.path ? [t.path] : [])),
    active: active?.path ?? null,
  });
}

/** Reopen the tabs the workspace had last time. Missing files are skipped. */
export async function restoreSession(root: string): Promise<void> {
  const memory = useSettings.getState().workspaces[root] ?? emptyMemory();
  for (const path of memory.tabs) {
    try {
      if ((await pathInfo(path)).exists) await openFile(path, { activate: false });
    } catch {
      // Unreadable files are simply not reopened.
    }
  }
  const tabs = useTabs.getState().tabs;
  const active = tabs.find((t) => t.path === memory.active) ?? tabs[0];
  if (active) activateTab(active.id);
}
