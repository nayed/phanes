import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/**
 * The only module that talks to Rust about files (src-tauri/src/fs.rs).
 * Components and stores never touch the file system any other way.
 */

export type EntryKind = "directory" | "markdown" | "image" | "other";

export interface Entry {
  name: string;
  path: string;
  kind: EntryKind;
}

export interface PathInfo {
  exists: boolean;
  isDir: boolean;
}

/** Errors from Rust arrive as strings; turn them into Errors. */
async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    throw e instanceof Error ? e : new Error(String(e));
  }
}

/** Folders first, then files, each sorted case-insensitively; dotfiles hidden. */
export const listDir = (path: string) => call<Entry[]>("list_dir", { path });
export const pathInfo = (path: string) => call<PathInfo>("path_info", { path });
export const readTextFile = (path: string) => call<string>("read_text_file", { path });
/** `~/.config/phanes/vimrc`, or null when there is none. */
export const readVimrc = () => call<string | null>("read_vimrc");
export const writeTextFile = (path: string, contents: string) =>
  call<void>("write_text_file", { path, contents });
export const createFile = (path: string) => call<void>("create_file", { path });
export const createDir = (path: string) => call<void>("create_dir", { path });
/** Never overwrites an existing item. */
export const renamePath = (from: string, to: string) => call<void>("rename_path", { from, to });
/** Copies next to the original ("name copy.md") and returns the new path. */
export const duplicatePath = (path: string) => call<string>("duplicate_path", { path });
/** Moves to the system trash, never a permanent delete. */
export const trashPath = (path: string) => call<void>("trash_path", { path });
/** Shows the item in GNOME Files. */
export const revealPath = (path: string) => call<void>("reveal_path", { path });
/** Checks a folder, returns its canonical path, and allows the preview to load its images. */
export const openWorkspaceDir = (path: string) => call<string>("open_workspace", { path });
/** Allows the preview to load images from a folder outside the workspace. */
export const allowAssetDir = (path: string) => call<void>("allow_asset_dir", { path });

/** Every markdown file under a folder (as the tree would show them), sorted, for Go to File. */
export const listMarkdownFiles = (root: string) => call<string[]>("list_markdown_files", { root });

/** One matching line (offsets in UTF-16 units, as JavaScript and CodeMirror count). */
export interface SearchHit {
  /** 1-based line number. */
  line: number;
  /** The first match, within the whole line: where to put the cursor. */
  column: number;
  length: number;
  /** The part of the line to show, with "…" where it was cut. */
  snippet: string;
  /** The matches within `snippet`, as [start, end). */
  ranges: Array<[number, number]>;
}

export interface SearchResults {
  /** `path` as the tree shows it; `real`, links resolved (one file can be reached two ways). */
  files: Array<{ path: string; real: string; hits: SearchHit[] }>;
  /** Matching lines found (at most 2,000). */
  total: number;
  /** More lines matched than were returned. */
  truncated: boolean;
  /** A newer search started first; these results are partial. */
  canceled: boolean;
  /** For a one-file search: the real paths searched, matches or not. */
  covered: string[];
}

/**
 * Search the text of the workspace's markdown files, as plain text,
 * case-insensitive unless the query has a capital letter. `unsaved` maps open
 * files with unsaved changes to their text, searched instead of the disk.
 * With `only`, just those files are searched (and a running full search isn't
 * stopped): results for them replace theirs in the last full results.
 */
export const searchWorkspace = (root: string, query: string, unsaved: Record<string, string>, only?: string[]) =>
  call<SearchResults>("search_workspace", { root, query, unsaved, only: only ?? null });

export type GitState = "conflicted" | "modified" | "renamed" | "added" | "untracked" | "deleted";

export interface GitStatus {
  /** The workspace's repository, or the repositories inside it; `gitDir` is watched. */
  repos: Array<{ top: string; gitDir: string }>;
  /** Changed paths (absolute, real); an untracked folder is listed instead of its files. */
  entries: Array<{ path: string; state: GitState; isDir: boolean }>;
  /** Shown folders reached through a link, and their real path: git's paths are real ones. */
  aliases: Array<{ shown: string; real: string }>;
}

/**
 * The git status of the workspace's files: its repository's, or when it isn't
 * in one, that of the repositories among `dirs` (the folders the tree shows).
 * Null without any (or without git).
 */
export const gitStatus = (root: string, dirs: string[]) => call<GitStatus | null>("git_status", { root, dirs });

/**
 * Watch exactly these folders (each without its subfolders) for changes made
 * outside Phanes; replaces the previous set.
 */
export const watchDirs = (dirs: string[]) => call<void>("watch_dirs", { dirs });
/** Called with the paths that changed in the watched folders, once per burst of changes. */
export const onFilesChanged = (fn: (paths: string[]) => void) =>
  listen<string[]>("fs-changed", (event) => fn(event.payload));

/** URL that loads a local file in the webview (Tauri's asset protocol). */
export const assetUrl = (path: string) => convertFileSrc(path);
